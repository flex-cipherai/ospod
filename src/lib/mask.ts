/** "hello@example.com" → "h••••@example.com": enough to recognise the address without exposing it. */
export function maskEmail(email: string | null | undefined): string | null {
  if (!email || !email.includes("@")) return null;
  const [user, domain] = email.split("@");
  return `${user.charAt(0)}${"•".repeat(Math.max(3, user.length - 1))}@${domain}`;
}
