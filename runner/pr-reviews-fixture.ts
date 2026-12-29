// Only recorded REST shapes. Never create a review, submit a comment or
// dismiss a decision on the provider.
import type { CheckGet } from "./check-provider.ts";
import type { Change } from "./engineering-contract.ts";
import type { Reviewer } from "./pr-reviews.ts";

export function reviewFixture(change: Change) {
  const pr = change.pr!;
  const root = "/repos/" + pr.repo, path = root + "/pulls/" + pr.number;
  const roster: Reviewer[] = [{ login:"reviewer",nodeId:"REVIEWER-1" }];
  const repo = { node_id:pr.repoId,full_name:pr.repo,id:4001 };
  const pull = { id:2001,node_id:pr.sourceId,number:pr.number,state:"open",merged:false,
    merged_at:null as string | null,merge_commit_sha:pr.merge,user:{ login:"builder",node_id:"U-BUILDER",type:"User" },
    base:{ repo,sha:pr.base,ref:"main" },head:{ repo,sha:pr.head,ref:"factory/" + change.origin.issue.number } };
  const actor = ({ login,nodeId }: Reviewer) => ({ login,node_id:nodeId,type:"User" });
  const at = Date.now() - 600000;
  const review = (id:number, state:string, reviewer = roster[0], head = pr.head) => ({
    id,state,user:actor(reviewer),commit_id:head,submitted_at:new Date(at + id * 1000).toISOString(),
    pull_request_url:"https://api.github.com" + path,body:"PRIVATE_REVIEW",
  });
  const reviews = [review(1,"APPROVED")];
  const dismissal = (row:typeof reviews[number], by = { login:"owner",nodeId:"OWNER-1" }) => ({
    id:row.id + 1000,event:"review_dismissed",actor:actor(by),created_at:new Date(at + row.id * 1000 + 500).toISOString(),
    dismissed_review:{ review_id:row.id,state:row.state.toLowerCase(),dismissal_message:"PRIVATE_REASON" },
  });
  const events: ReturnType<typeof dismissal>[] = [];
  const dismiss = (row:typeof reviews[number], by?:Reviewer) => {
    events.push(dismissal(row,by));
    row.state = "DISMISSED";
  };
  const reviewsPath = path + "/reviews?per_page=100&page=";
  const eventsPath = root + "/issues/" + pr.number + "/events?per_page=100&page=";
  const responses = new Map<string,unknown>([[path,pull],[reviewsPath + "1",reviews],[eventsPath + "1",events]]);
  const get: CheckGet = async p => {
    if (!responses.has(p)) throw Error("Unrecorded GET");
    return structuredClone(responses.get(p));
  };
  return { roster,pull,path,review,reviews,events,dismiss,at,reviewsPath,eventsPath,responses,get };
}
