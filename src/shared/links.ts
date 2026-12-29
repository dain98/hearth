// Brackets only belong to a link in pairs, and punctuation only when more of the link follows.
const pair = String.raw`\([^\s<>"()]*\)|\[[^\s<>"[\]]*\]`;
const link = new RegExp(String.raw`(https?://(?:[^\s<>"()[\]]|${pair})*(?:[^\s<>"()[\].,;:!?']|${pair}))`, "i");

/** Text cut up so that every second piece, starting from the second, is a link. */
export const splitLinks = (text: string) => text.split(link);
