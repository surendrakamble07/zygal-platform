const indiaDateTimeFormatter = new Intl.DateTimeFormat("en-IN", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
  timeZone: "Asia/Kolkata",
  timeZoneName: "short",
});

export function formatIndiaDateTime(value: Date): string {
  const parts = indiaDateTimeFormatter.formatToParts(value);
  const part = (type: string): string => {
    const formattedPart = parts.find((item) => item.type === type);
    if (!formattedPart) {
      throw new Error(`Missing ${type} in formatted date/time.`);
    }
    return formattedPart.value;
  };

  return `${part("day")} ${part("month")} ${part("year")}, ${
    part("hour")
  }:${part("minute")} ${part("dayPeriod").toUpperCase()} ${
    part("timeZoneName")
  }`;
}
