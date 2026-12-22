/**
 * How the crew is shown: as a hive. Display only, so no code, log field, agent id or file is renamed.
 * Every place the page or the report names a part of the crew takes the name from here, bee first.
 */
export const HIVE = {
  queen: { bee: "Queen", role: "runs the night", room: "Queen" },
  scout: { bee: "Scout", role: "fetch and check", room: "Landing board" },
  diagnoser: { bee: "Nurse", role: "Diagnoser", room: "Nursery" },
  fixer: { bee: "Builder", role: "Fixer (Tirion)", room: "Workshop" },
  reviewer: { bee: "Guard", role: "Reviewer", room: "Gate" },
  reporter: { bee: "Dancer", role: "Reporter", room: "Dance floor" },
  human: { bee: "you", role: "a person", room: "Set aside" },
} as const;

export type HiveMember = keyof typeof HIVE;

/** Both names, bee first, such as "Nurse · Diagnoser". */
export function hiveName(id: string): string {
  const member = Object.hasOwn(HIVE, id) ? HIVE[id as HiveMember] : undefined;
  return member ? `${member.bee} · ${member.role}` : id;
}

/** The bee's name alone, for short messages such as "Nurse → Builder". */
export function beeName(id: string): string {
  const member = Object.hasOwn(HIVE, id) ? HIVE[id as HiveMember] : undefined;
  return member ? member.bee : id;
}

/** The hive's words for the things the crew deals with. */
export const HIVE_WORDS = {
  pullRequest: "cell",
  ready: "honey",
  repaired: "mended by the colony",
  "needs-human": "set aside for you",
  lessons: "hive memory",
  budgets: "stores",
} as const;

/** The seven steps of a cell, as the page names them, with the night's steps behind each. */
export const TRAIL = [
  { name: "Fetch", steps: ["sync"] },
  { name: "Check", steps: ["check"] },
  { name: "Publish", steps: ["publish"] },
  { name: "Gate", steps: ["sonar"] },
  { name: "Repair", steps: ["repair"] },
  { name: "Recheck", steps: ["republish", "resonar"] },
  { name: "Verdict", steps: ["verdict"] },
] as const;
