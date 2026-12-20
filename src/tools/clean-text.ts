const OWNER_REPO = String.raw`[\w.-]+\/[\w.-]+`;

// [text](https://github.com/...) and the image form of it.
const MARKDOWN_LINK = /!?\[([^[\]]*)\]\(\s*<?(?:https?:\/\/)?(?:www\.)?github\.com\/[^()]*\)/gi;
const ANGLE_LINK = /<((?:https?:\/\/)(?:www\.)?github\.com\/[^<>\s]*)>/gi;
// Not gist.github.com or example.com/github.com, which are other addresses.
const LINK_START = /(?<![\w./-])(?:https?:\/\/)?(?:www\.)?github\.com\//gi;
const CLOSING_KEYWORD = new RegExp(
  String.raw`(?<![\w-])(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?):?\s+` +
    String.raw`(?=(?:${OWNER_REPO})?#\d|GH-\d|${OWNER_REPO}\/(?:issues|pull)\/\d)`,
  "gi",
);
// The first part matches character codes such as &#39;, which are not references.
const REFERENCE = /&#\d+;|([\w.-]?)(?:#|\bGH-)(\d+)(?![a-z0-9])/gi;
const MENTION = /(?<!@)@+(?=[a-z0-9])/gi;

/**
 * Removes everything from a pull request's text that GitHub would turn into a notification or a
 * link back: mentions, references, github.com links and closing keywords.
 */
export function cleanText(text: string): string {
  return unlinkMarkdown(text)
    .replace(ANGLE_LINK, "$1")
    .replace(LINK_START, "")
    .replace(CLOSING_KEYWORD, "")
    .replace(REFERENCE, (match: string, before?: string, number?: string) => {
      if (number === undefined) return match;
      return before ? `${before} no. ${number}` : `no. ${number}`;
    })
    .replace(MENTION, (signs: string, offset: number, whole: string) => {
      // A single @ after a letter or digit is part of an email address.
      const isEmail = signs === "@" && /[a-z0-9]/i.test(whole.charAt(offset - 1));
      return isEmail ? signs : "";
    });
}

/** Repeats, because a badge is an image link inside another link. */
function unlinkMarkdown(text: string): string {
  let current = text;
  for (;;) {
    const next = current.replace(MARKDOWN_LINK, "$1");
    if (next === current) return current;
    current = next;
  }
}
