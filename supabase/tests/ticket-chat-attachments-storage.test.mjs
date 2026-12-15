import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const migration = readFileSync(
  new URL('../migrations/20261215112000_create_ticket_chat_attachments_bucket.sql', import.meta.url),
  'utf8',
)
const ticketChat = readFileSync(
  new URL('../../web/src/components/TicketChat.tsx', import.meta.url),
  'utf8',
)

test('ticket chat bucket is private and matches the component image limits', () => {
  assert.match(migration, /'ticket-chat-attachments',\s*'ticket-chat-attachments',\s*false,\s*5242880/i)
  assert.match(
    migration,
    /ARRAY\['image\/avif', 'image\/gif', 'image\/jpeg', 'image\/png', 'image\/webp'\]/i,
  )
  assert.match(ticketChat, /const MAX_IMAGE_SIZE = 5 \* 1024 \* 1024/)
  for (const mime of ['image/avif', 'image/gif', 'image/jpeg', 'image/png', 'image/webp']) {
    assert.ok(ticketChat.includes(`'${mime}'`), `component must support ${mime}`)
  }
})

test('Storage policies are bucket- and ticket-scoped with only required operations', () => {
  const policies = [...migration.matchAll(/CREATE POLICY ticket_chat_attachments_(read|upload|delete)[\s\S]*?;/gi)]
  assert.deepEqual(policies.map((match) => match[1].toLowerCase()), ['read', 'upload', 'delete'])
  for (const [policy] of policies) {
    assert.match(policy, /bucket_id = 'ticket-chat-attachments'/i)
    assert.match(policy, /public\.can_access_ticket_chat\(/i)
  }
  assert.doesNotMatch(migration, /FOR UPDATE|CREATE POLICY[^;]+FOR UPDATE/is)
  assert.match(migration, /owner = auth\.uid\(\) OR owner_id = auth\.uid\(\)::text/i)
  assert.doesNotMatch(migration, /ticket_messages|ticket-chat-attachments[^;\n]*public\s*=\s*true/i)
})

test('Storage paths match the component ticket and randomized image filename convention', () => {
  assert.match(
    ticketChat,
    /attachmentPath = `\$\{ticketId\}\/\$\{crypto\.randomUUID\(\)\}\.\$\{extension\}`/,
  )
  assert.equal(
    [...migration.matchAll(/name ~\* '([^']+)'/g)].length,
    6,
    'read, upload, and delete must each validate the path before ticket-id casting',
  )
  assert.match(ticketChat, /createSignedUrl\(row\.attachment_path, 3600\)/)
  assert.match(ticketChat, /\.remove\(\[attachmentPath\]\)/)
  assert.match(ticketChat, /contentType: file\.type,\s*upsert: false/)
})
