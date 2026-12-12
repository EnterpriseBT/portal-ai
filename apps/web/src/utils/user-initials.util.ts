/**
 * The letters a user's avatar shows (#1282). The app never loads a profile
 * picture: an identity provider's picture URL points at a third party
 * (Gravatar, Google), which every signed-in browser would then contact.
 *
 * The first letters of the name's first and last words ("Ada Lovelace" →
 * "AL"), else the email's first letter, else null (the avatar shows its
 * person icon). Letters are taken per character, so a name starting with an
 * emoji or an accented letter isn't split in half.
 */
export function userInitials(
  name?: string | null,
  email?: string | null
): string | null {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length > 0) {
    const first = Array.from(words[0])[0];
    const last = words.length > 1 ? Array.from(words[words.length - 1])[0] : "";
    return (first + last).toLocaleUpperCase();
  }
  const local = (email ?? "").trim();
  return local ? Array.from(local)[0].toLocaleUpperCase() : null;
}
