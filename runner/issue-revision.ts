// The revision of an issue is the time its title, body or state last changed.
// GitHub's updatedAt also moves with every comment, label and assignee, which
// changes nothing that someone working from the issue has read.
import { sourceTime } from "./jobs.ts";

/** GraphQL fields of an issue that `issueRevision` needs */
export const REVISION_FIELDS = `createdAt lastEditedAt
  content: timelineItems(itemTypes: [RENAMED_TITLE_EVENT, CLOSED_EVENT, REOPENED_EVENT], last: 1) { nodes {
    ... on RenamedTitleEvent { createdAt } ... on ClosedEvent { createdAt } ... on ReopenedEvent { createdAt }
  } }`;

/** Undefined if GitHub's answer is incomplete. Never guess an older revision. */
export function issueRevision(node: any): string | undefined {
  const events = node?.content?.nodes;
  if (node?.lastEditedAt === undefined || !Array.isArray(events) || events.length > 1) return;
  const times = [node.createdAt, ...(node.lastEditedAt === null ? [] : [node.lastEditedAt]), ...events.map(e => e?.createdAt)]
    .map(sourceTime);
  if (times.every(time => time !== null)) return times.sort().at(-1);
}

/**
 * Does a saved revision still describe the live source? Up to 0.6.0 an issue was saved with updatedAt. That is never
 * earlier than its last change, so a live revision up to the saved time means the same content.
 */
export const sameRevision = (type: string, saved: string | undefined, live: string | undefined) =>
  saved === live || (type === "issue" && !!saved && !!live && live <= saved);
