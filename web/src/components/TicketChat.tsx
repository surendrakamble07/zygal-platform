import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '../auth/auth-context'
import { useToast } from './ToastProvider'
import { supabase } from '../lib/supabase'
import {
  getProjectTeamLeadIds,
  insertTicketNotifications,
  invalidateTicketNotificationQueries,
} from '../lib/ticket-notifications'

const CHAT_BUCKET = 'ticket-chat-attachments'
const MAX_IMAGE_SIZE = 5 * 1024 * 1024
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/avif': 'avif',
  'image/gif': 'gif',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
}

interface TicketMessageRow {
  id: string
  ticket_id: string
  author_id: string
  message: string
  attachment_path: string | null
  created_at: string
}

interface TicketMessage extends TicketMessageRow {
  author_name: string
  attachment_url: string | null
}

interface TicketChatRead {
  user_id: string
  last_read_at: string
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === 'object') {
    const fields = error as {
      message?: unknown
      code?: unknown
      details?: unknown
      hint?: unknown
    }
    const parts = [
      typeof fields.message === 'string' ? fields.message : null,
      typeof fields.code === 'string' ? `Code: ${fields.code}` : null,
      typeof fields.details === 'string' ? `Details: ${fields.details}` : null,
      typeof fields.hint === 'string' ? `Hint: ${fields.hint}` : null,
    ].filter((part): part is string => !!part)
    if (parts.length) return parts.join(' — ')
  }
  return String(error)
}

function formatChatTimestamp(value: string): string {
  return new Date(value).toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function displayMessage(message: string): string {
  return message.replace(/^\[Migrated (?:Work Log|Comment)\]\s*/, '')
}

interface Props {
  ticketId: string
  projectId: string
  currentAssigneeId: string | null
  ticketLabel: string
}

export default function TicketChat({
  ticketId,
  projectId,
  currentAssigneeId,
  ticketLabel,
}: Props) {
  const { profile } = useAuth()
  const toast = useToast()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState('')
  const [attachment, setAttachment] = useState<File | null>(null)
  const [isVisible, setIsVisible] = useState(
    () => typeof IntersectionObserver === 'undefined',
  )
  const fileInput = useRef<HTMLInputElement>(null)
  const messageEnd = useRef<HTMLDivElement>(null)
  const section = useRef<HTMLElement>(null)
  const wasVisible = useRef(false)
  const lastMarkedMessageId = useRef<string | null>(null)
  const attachmentPreview = useMemo(
    () => attachment ? URL.createObjectURL(attachment) : null,
    [attachment],
  )

  useEffect(() => {
    return () => {
      if (attachmentPreview) URL.revokeObjectURL(attachmentPreview)
    }
  }, [attachmentPreview])

  useEffect(() => {
    const element = section.current
    if (!element) return
    if (typeof IntersectionObserver === 'undefined') return

    const observer = new IntersectionObserver(([entry]) => {
      setIsVisible(entry.isIntersecting)
    }, { threshold: 0.1 })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const access = useQuery({
    queryKey: ['ticket-chat-access', ticketId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('can_access_ticket_chat', {
        p_ticket_id: ticketId,
      })
      if (error) throw error
      if (typeof data !== 'boolean') {
        throw new Error('The chat access check returned an unexpected response.')
      }
      return data
    },
  })

  const messages = useQuery({
    queryKey: ['ticket-messages', ticketId],
    enabled: access.data === true && isVisible,
    refetchInterval: isVisible ? 10_000 : false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ticket_messages')
        .select('id, ticket_id, author_id, message, attachment_path, created_at')
        .eq('ticket_id', ticketId)
        .order('created_at', { ascending: true })
      if (error) throw error

      const rows = (data ?? []) as TicketMessageRow[]
      const authorIds = [...new Set(rows.map((row) => row.author_id))]
      const peopleResult = authorIds.length
        ? await supabase.from('profiles').select('id, full_name').in('id', authorIds)
        : { data: [], error: null }
      if (peopleResult.error) throw peopleResult.error
      const people = new Map<string, string>(
        (peopleResult.data ?? []).map((person): [string, string] => [
          person.id,
          person.full_name,
        ]),
      )

      return Promise.all(rows.map(async (row): Promise<TicketMessage> => {
        let attachmentUrl: string | null = null
        if (row.attachment_path) {
          const { data: signed, error: signedError } = await supabase.storage
            .from(CHAT_BUCKET)
            .createSignedUrl(row.attachment_path, 3600)
          if (signedError) throw signedError
          attachmentUrl = signed.signedUrl
        }
        return {
          ...row,
          author_name: people.get(row.author_id) ?? 'Unknown employee',
          attachment_url: attachmentUrl,
        }
      }))
    },
  })

  const sendMessage = useMutation({
    mutationFn: async ({ message, file }: { message: string; file: File | null }) => {
      if (!profile?.id) throw new Error('Your signed-in profile is unavailable.')

      let attachmentPath: string | null = null
      if (file) {
        const extension = IMAGE_EXTENSIONS[file.type]
        if (!extension) throw new Error('Choose a JPG, PNG, GIF, WebP, or AVIF image.')
        if (file.size > MAX_IMAGE_SIZE) throw new Error('Images must be 5 MB or smaller.')

        attachmentPath = `${ticketId}/${crypto.randomUUID()}.${extension}`
        const { error: uploadError } = await supabase.storage
          .from(CHAT_BUCKET)
          .upload(attachmentPath, file, {
            contentType: file.type,
            upsert: false,
          })
        if (uploadError) throw uploadError
      }

      const { error: insertError } = await supabase.from('ticket_messages').insert({
        ticket_id: ticketId,
        author_id: profile.id,
        message,
        attachment_path: attachmentPath,
      })
      if (insertError) {
        if (attachmentPath) {
          const { error: cleanupError } = await supabase.storage
            .from(CHAT_BUCKET)
            .remove([attachmentPath])
          if (cleanupError) {
            throw new Error(
              `${insertError.message} (The uploaded image could not be removed: ${cleanupError.message})`,
            )
          }
        }
        throw insertError
      }
    },
    onSuccess: async () => {
      setDraft('')
      setAttachment(null)
      toast.success('Message sent.')
      void queryClient.invalidateQueries({ queryKey: ['ticket-messages', ticketId] })
      try {
        if (!profile?.id) return
        let assigneeId = currentAssigneeId
        if (!assigneeId) {
          const { data, error } = await supabase
            .from('ticket_assignments')
            .select('assigned_to')
            .eq('ticket_id', ticketId)
            .eq('is_current', true)
            .maybeSingle()
          if (error) throw error
          assigneeId = data?.assigned_to ?? null
        }

        const recipients = assigneeId === profile.id
          ? await getProjectTeamLeadIds(projectId)
          : assigneeId ? [assigneeId] : []
        const recipientsToNotify = recipients.filter((recipientId) => recipientId !== profile.id)
        if (!recipientsToNotify.length) return

        await insertTicketNotifications(
          ticketId,
          'Commented',
          `New chat message from ${profile.full_name} for ${ticketLabel}.`,
          recipientsToNotify,
        )
        invalidateTicketNotificationQueries(queryClient, recipientsToNotify)
      } catch (error) {
        toast.error(`Message sent, but its notification could not be sent: ${errorMessage(error)}`)
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const chatReads = useQuery({
    queryKey: ['ticket-chat-reads', ticketId],
    enabled: access.data === true && isVisible,
    refetchInterval: isVisible ? 10_000 : false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('ticket_chat_reads')
        .select('ticket_id, user_id, last_read_at')
        .eq('ticket_id', ticketId)
      if (error) throw error
      return (data ?? []) as TicketChatRead[]
    },
  })

  const markChatRead = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc('mark_ticket_chat_read', {
        p_ticket_id: ticketId,
      })
      if (error) throw error
    },
    onError: (error) => toast.error(`Could not mark ticket chat as read: ${errorMessage(error)}`),
  })

  const latestMessageId = messages.data?.at(-1)?.id ?? null
  useEffect(() => {
    if (!isVisible) {
      wasVisible.current = false
      return
    }
    if (access.data !== true || !messages.data) return

    const becameVisible = !wasVisible.current
    const hasNewMessage = latestMessageId !== lastMarkedMessageId.current
    if (!becameVisible && !hasNewMessage) return

    wasVisible.current = true
    lastMarkedMessageId.current = latestMessageId
    markChatRead.mutate()
  }, [access.data, isVisible, latestMessageId, markChatRead, messages.data])

  useEffect(() => {
    messageEnd.current?.scrollIntoView({ behavior: 'smooth', block: 'end' })
  }, [messages.data])

  const latestOtherReadAt = (chatReads.data ?? [])
    .filter((read) => read.user_id !== profile?.id)
    .reduce<string | null>((latest, read) => {
      if (!latest || Date.parse(read.last_read_at) > Date.parse(latest)) {
        return read.last_read_at
      }
      return latest
    }, null)

  function chooseAttachment(file: File) {
    if (!IMAGE_EXTENSIONS[file.type]) {
      toast.error('Choose a JPG, PNG, GIF, WebP, or AVIF image.')
      return
    }
    if (file.size > MAX_IMAGE_SIZE) {
      toast.error('Images must be 5 MB or smaller.')
      return
    }
    setAttachment(file)
  }

  function submitMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const message = draft.trim()
    if ((!message && !attachment) || sendMessage.isPending) return
    sendMessage.mutate({ message, file: attachment })
  }

  return (
    <section
      className="card ticket-chat-card"
      aria-labelledby="ticket-chat-heading"
      ref={section}
    >
      <div>
        <p className="muted small">Ticket conversation</p>
        <h2 id="ticket-chat-heading">Chat</h2>
      </div>

      {access.isError ? (
        <div className="banner error" role="alert">
          Could not verify access to this ticket&apos;s chat: {errorMessage(access.error)}
        </div>
      ) : access.isPending ? (
        <div className="empty-state compact" role="status">Checking chat access…</div>
      ) : access.data === false ? (
        <div className="banner info" role="status">
          You do not have access to this ticket&apos;s chat.
        </div>
      ) : (
        <>
          <div className="ticket-chat-messages" aria-live="polite" aria-label="Ticket chat messages">
            {messages.isError && (
              <div className="banner error" role="alert">
                Could not load chat messages: {errorMessage(messages.error)}
              </div>
            )}
            {chatReads.isError && (
              <div className="banner error" role="alert">
                Could not load chat read status: {errorMessage(chatReads.error)}
              </div>
            )}
            {messages.isPending ? (
              <div className="empty-state compact" role="status">Loading messages…</div>
            ) : messages.data?.length === 0 ? (
              <div className="empty-state compact">No messages yet. Start the conversation.</div>
            ) : (
              messages.data?.map((message) => {
                const isOwnMessage = message.author_id === profile?.id
                return (
                  <article
                    className={`ticket-chat-message${isOwnMessage ? ' own' : ''}`}
                    key={message.id}
                  >
                    <div className="ticket-chat-message-meta">
                      <strong>{isOwnMessage ? 'You' : message.author_name}</strong>
                      <time dateTime={message.created_at}>
                        {formatChatTimestamp(message.created_at)}
                      </time>
                      {isOwnMessage && chatReads.data && (
                        <span
                          className={`ticket-chat-receipt${latestOtherReadAt && Date.parse(latestOtherReadAt) >= Date.parse(message.created_at) ? ' read' : ''}`}
                          aria-label={
                            latestOtherReadAt && Date.parse(latestOtherReadAt) >= Date.parse(message.created_at)
                              ? 'Read by another participant'
                              : 'Sent, not yet read by another participant'
                          }
                          title={
                            latestOtherReadAt && Date.parse(latestOtherReadAt) >= Date.parse(message.created_at)
                              ? 'Read'
                              : 'Sent'
                          }
                        >
                          {latestOtherReadAt && Date.parse(latestOtherReadAt) >= Date.parse(message.created_at)
                            ? '✓✓'
                            : '✓'}
                        </span>
                      )}
                    </div>
                    <div className="ticket-chat-bubble">
                      {message.message && <p>{displayMessage(message.message)}</p>}
                      {message.attachment_url && (
                        <img
                          className="ticket-chat-image"
                          src={message.attachment_url}
                          alt={`Image shared by ${isOwnMessage ? 'you' : message.author_name}`}
                          loading="lazy"
                        />
                      )}
                    </div>
                  </article>
                )
              })
            )}
            <div ref={messageEnd} />
          </div>

          <form className="ticket-chat-composer" onSubmit={submitMessage}>
            {attachment && attachmentPreview && (
              <div className="ticket-chat-attachment-preview">
                <img src={attachmentPreview} alt="Selected image preview" />
                <div>
                  <strong>{attachment.name}</strong>
                  <span>{(attachment.size / (1024 * 1024)).toFixed(2)} MB</span>
                </div>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => setAttachment(null)}
                  aria-label="Remove selected image"
                >
                  Remove
                </button>
              </div>
            )}
            <div className="ticket-chat-compose-row">
              <input
                ref={fileInput}
                className="ticket-chat-file-input"
                type="file"
                accept="image/*"
                aria-label="Choose an image attachment"
                tabIndex={-1}
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0]
                  event.currentTarget.value = ''
                  if (file) chooseAttachment(file)
                }}
              />
              <button
                type="button"
                className="secondary ticket-chat-photo-button"
                onClick={() => fileInput.current?.click()}
                disabled={sendMessage.isPending}
              >
                Add image
              </button>
              <textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onPaste={(event) => {
                  const imageItem = Array.from(event.clipboardData.items)
                    .find((item) => item.type.startsWith('image/'))
                  const file = imageItem?.getAsFile()
                  if (file) {
                    event.preventDefault()
                    chooseAttachment(file)
                  }
                }}
                placeholder="Write a message…"
                aria-label="Write a chat message"
                rows={2}
                disabled={sendMessage.isPending}
              />
              <button
                type="submit"
                disabled={
                  sendMessage.isPending ||
                  (!draft.trim() && !attachment) ||
                  !profile?.id
                }
              >
                {sendMessage.isPending ? 'Sending…' : 'Send'}
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  )
}
