// Which reminders are due right now. Pure, so it can be tested.
export type Person = { id: string; email: string; role: string };
export type Subscription = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string; lead_minutes: number };
export type Lesson = { id: string; title?: string; status?: string; assignee?: string; assignees?: string[]; startDate?: string; startTime?: string; reminder?: number };

export function melbourneNow(now = new Date()): { date: string; minutes: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: "Australia/Melbourne", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
}

export function dueReminders(lessons: Lesson[], people: Person[], subscriptions: Subscription[], now: { date: string; minutes: number }) {
  const out: { subscription: Subscription; lesson: Lesson; startsAt: string }[] = [];
  for (const lesson of lessons) {
    const time = /^(\d\d):(\d\d)$/.exec(lesson.startTime || "");
    if (!time || lesson.startDate !== now.date || lesson.status === "Completed" || lesson.status === "Cancelled") continue;
    const start = Number(time[1]) * 60 + Number(time[2]);
    const own = Number(lesson.reminder) || 0;
    for (const subscription of subscriptions) {
      const person = people.find((item) => item.id === subscription.user_id);
      if (!person) continue;
      const assigned = [lesson.assignee, ...(lesson.assignees || [])].some((email) => (email || "").toLowerCase() === person.email);
      // Students hear about every lesson of theirs. Managers only about ones with a reminder set.
      const lead = person.role === "manager" ? own : assigned ? own || subscription.lead_minutes : 0;
      if (lead > 0 && now.minutes >= start - lead && now.minutes < start) out.push({ subscription, lesson, startsAt: `${lesson.startDate}T${lesson.startTime}` });
    }
  }
  return out;
}
