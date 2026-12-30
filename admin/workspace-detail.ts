import { REVIEW_CSS, REVIEW_JS } from "./workspace-review-view.ts";
import { CONTRIBUTION_JS } from "./workspace-contribution-view.ts";
import { WORKBENCH_CSS, WORKBENCH_JS } from "./workspace-workbench-view.ts";
import { PR_EVIDENCE_CSS, PR_EVIDENCE_JS } from "./workspace-pr-evidence-view.ts";
import { PERSPECTIVE_CSS, PERSPECTIVE_JS } from "./workspace-perspective-view.ts";

// Inserted into WORK_JS. All labels, contexts and relations come from the
// current scoped overview. Only the canonical item URL goes on the clipboard.
export const DETAIL_CSS = `
${REVIEW_CSS}
${WORKBENCH_CSS}
${PR_EVIDENCE_CSS}
${PERSPECTIVE_CSS}
body:has(#work-detail[open]) { overflow:hidden }
.item-choices { display:grid; gap:.65rem; margin-top:1rem }
.item-choices button { padding:.85rem 1rem; font:inherit; text-align:left; color:var(--accent); background:var(--soft); border:1px solid var(--line); border-radius:.6rem; cursor:pointer; overflow-wrap:anywhere }
.item-choices button:hover { border-color:var(--accent) }
.item-links { display:flex; flex-wrap:wrap; gap:.5rem 1rem; margin:1.5rem auto 0; max-width:74rem; padding-top:.5rem; font-size:.9rem; border-top:1px solid var(--line) }
.item-links a { display:flex; align-items:center; gap:.4rem }
#work-detail {
  position:fixed; inset:0 0 0 auto; margin:0; padding:0 clamp(1rem,3vw,1.75rem) 2rem;
  width:min(100%,40rem); max-width:none; height:100vh; height:100dvh; max-height:none;
  overflow:auto; overscroll-behavior:contain; color:var(--fg); background:var(--tile);
  border:0; border-left:1px solid var(--line); box-shadow:-.5rem 0 2rem #06142b24
}
#work-detail::backdrop { background:#06142b66 }
#work-detail.maximized { width:100%; border:0 }
@media (prefers-reduced-motion:no-preference) {
  @keyframes item-slide { from { transform:translateX(100%) } }
  #work-detail[open] { animation:item-slide .2s ease-out; transition:width .18s ease-out }
}
.item-tools,.item-copy,.item-card { max-width:74rem; margin-inline:auto }
.item-tools,.item-context,.item-source { display:flex; align-items:center; flex-wrap:wrap; gap:.6rem 1rem }
.item-tools { padding-block:.8rem; background:var(--tile); border-bottom:1px solid var(--line); gap:.5rem }
@media (min-height:36rem) {
  #work-detail { scroll-padding-top:9rem }
  .item-tools { position:sticky; top:0; z-index:1 }
}
.item-tools button,.item-context select,.item-copy input {
  font:inherit; font-size:.9375rem; background:var(--tile); color:var(--fg); border:1px solid var(--muted);
  border-radius:.5rem; padding:.55rem .75rem; max-width:100%; min-width:0; min-height:2.75rem
}
.item-tools button { color:var(--accent); font-weight:600; border-color:var(--accent); cursor:pointer; overflow-wrap:anywhere }
.item-tools button[data-action=back] { border-color:transparent; padding-inline:0; margin-right:auto; text-align:left }
.item-tools button:hover { background:var(--sel) }
@media (max-width:29rem) {
  .item-tools button[data-action=back] { flex-basis:100% }
}
.item-copy { font-size:.9rem; color:var(--muted) }
.item-copy:not(:empty) { margin-top:.7rem }
.item-copy input { width:100%; margin-top:.5rem }
.item-context { color:var(--muted); font-size:.875rem; margin-top:1.25rem }
.item-context strong { color:var(--fg) }
.item-card h1 { margin:.75rem 0 1.25rem; line-height:1.3 }
.item-facts { display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,11rem),1fr)); gap:1rem;
  padding:1.1rem 0; margin:0; border-block:1px solid var(--line) }
.item-facts dt { color:var(--muted); font-size:.875rem }
.item-facts dd { margin:.2rem 0 0; font-weight:600 }
.item-source { margin-top:1rem; justify-content:space-between }
.item-source a,.item-related a { font-weight:600 }
.item-note { font-size:.92rem; margin-top:.75rem }
.item-extra { background:var(--soft); border-radius:.75rem; margin-top:1.25rem; padding:1rem }
.item-extra h2 { margin:0 0 1rem; font-size:1rem }
.item-extra dl { border:0; padding:0; grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr)) }
.item-extra dd { font-weight:400 }
.item-related h2 { margin:1.6rem 0 .65rem }
.item-related ul { list-style:none; padding:0; margin:0 }
.item-related li { border-top:1px solid var(--line); padding:.7rem 0 }
.item-related li:last-child { padding-bottom:0 }
.item-related span { display:block; color:var(--muted); font-size:.875rem }
.item-related a { display:inline-block; padding-inline:0 }
`;

export const DETAIL_JS = `
  ${REVIEW_JS}
  ${CONTRIBUTION_JS}
  ${WORKBENCH_JS}
  ${PR_EVIDENCE_JS}
  ${PERSPECTIVE_JS}
  function appendSource(card, item, verifiedDraft = false) {
    const draft = item.type === "draft";
    const kind = draft ? t.reason.draft : item.type === "pr" ? "GitHub Pull Request" : "GitHub Issue";
    const source = el("div", null, "item-source");
    source.append(el("strong", kind + " · " + ref(item)));
    const github = "https://github.com/" + item.repo + (item.type === "pr" ? "/pull/" : "/issues/") + item.number;
    const validDraft = verifiedDraft && item.actions.includes("continue") && /^\\/workspace\\/drafts\\/[\\w-]+$/.test(item.url);
    if (draft ? validDraft : item.url === github) {
      const link = el("a", draft ? t.resume : t.source);
      link.href = item.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      source.append(link);
    } else if (!draft || verifiedDraft) source.append(el("span", t.missingId));
    card.append(source);
  }

  function renderDetail(root, selection, controls, offers) {
    const { item, project } = selection;
    const historical = item.group === "history";
    const proof = selection.source === "github" && prProof(item, project);
    const available = selection.source === "github" && ["issue","pr"].includes(item.type) && !!item.sourceRevision;
    const editing = available && inWorkbench();
    const reviewing = !!selection.review && inPerspectives();
    root.classList.toggle("perspectives", reviewing);
    root.classList.toggle("workbench", editing);
    const d = lang === "de" ? {
      back: "Zurück zu „Meine Arbeit“", copy: "Link kopieren", copied: "Link kopiert.",
      open: "Workbench öffnen", details: "Zurück zur Aufgabe",
      maximize: "Maximieren", restore: "Verkleinern", more: "Weitere Details",
      contexts: "Verknüpfte Projekte", assignedBy: "Quelle der Zuweisung",
      reference: "Schreibgeschützter Verweis auf eine offene Aufgabe außerhalb von „Meine Arbeit“.",
      outcome: { open: "Offen", closed: "Geschlossen", completed: "Abgeschlossen", merged: "Zusammengeführt" },
      ended: "Abschluss", none: "Niemand", readOnly: "Dieser Eintrag ist schreibgeschützt. In der Factory sind keine weiteren Aktionen möglich.",
      manual: "Markierten Link kopieren", status: "Status", reason: "Anlass", age: "Alter",
      revision: "Quellversion",
      revisionMissing: "Die Quelle liefert keine Versionsangabe.", related: "Verknüpfte Aufgaben",
      relation: { blocks: "Blockiert", blockedBy: "Blockiert durch", issue: "Zugehöriges Issue", pr: "Zugehöriger Pull Request" },
    } : {
      back: "Back to My Work", copy: "Copy link", copied: "Link copied.",
      open: "Open Workbench", details: "Back to item",
      maximize: "Maximize", restore: "Restore", more: "Additional details",
      contexts: "Linked projects", assignedBy: "Assignment source",
      reference: "Read-only reference to an open item outside My Work.",
      outcome: { open: "Open", closed: "Closed", completed: "Completed", merged: "Merged" },
      ended: "Ended", none: "No one", readOnly: "This record is read-only. No further factory actions are available.",
      manual: "Copy the selected link", status: "Status", reason: "Reason", age: "Age",
      revision: "Source revision",
      revisionMissing: "The source did not provide a revision.", related: "Related work",
      relation: { blocks: "Blocks", blockedBy: "Blocked by", issue: "Related issue", pr: "Related pull request" },
    };
    const tools = el("div", null, "item-tools");
    const label = reviewing && measurementIds()?.[2] ? (lang === "de" ? "Zurück zum Vergleich" : "Back to comparison") :
      reviewing ? new URL(location.href).hash === "#review"
      ? lang === "de" ? "Zurück zum Pull Request" : "Back to pull request"
      : lang === "de" ? "Zurück zur Prüfung" : "Back to review"
      : editing ? d.details : d.back;
    const back = el("button", "← " + label), copy = el("button", d.copy);
    back.type = copy.type = "button";
    back.setAttribute("aria-label", label);
    back.dataset.action = "back";
    copy.dataset.action = "copy";
    back.addEventListener("click", controls.back);
    const expand = el("button"), extra = el("section", null, "item-extra");
    extra.id = "item-extra";
    expand.type = "button";
    expand.dataset.action = "maximize";
    expand.setAttribute("aria-controls", extra.id);
    function resize(maximized) {
      root.classList.toggle("maximized", maximized);
      extra.hidden = !maximized;
      expand.textContent = maximized ? d.restore : d.maximize;
      expand.setAttribute("aria-expanded", String(maximized));
    }
    resize(root.classList.contains("maximized"));
    expand.addEventListener("click", () => resize(extra.hidden));
    tools.append(back, copy);
    if (!editing && !reviewing) tools.append(expand);
    const result = el("div", null, "item-copy");
    result.setAttribute("role", "status");
    copy.addEventListener("click", async () => {
      const url = controls.url(selection.ref) + (editing ? "#workbench" : reviewing ? new URL(location.href).hash : "");
      try {
        await navigator.clipboard.writeText(url);
        result.textContent = d.copied;
      } catch {
        const field = el("input");
        field.readOnly = true;
        field.value = url;
        field.setAttribute("aria-label", d.manual);
        result.replaceChildren(el("span", d.manual), field);
        field.select();
      }
    });

    const stamp = offers?.find(offer => offer.kind === "continue")?.stamp;
    if (editing) return renderWorkbench(root, selection, tools, result, stamp);
    if (!reviewing && item.type === "pr" && selection.source === "github") {
      const review = el("button", lang === "de" ? "Prüfen" : "Review");
      review.type = "button";
      review.dataset.action = "perspectives";
      review.addEventListener("click", () => controls.perspectives());
      tools.append(review);
    }
    if (available) {
      const open = el("button", d.open, "workbench-open");
      open.type = "button";
      open.dataset.action = "workbench";
      open.addEventListener("click", () => controls.workbench(selection.ref));
      tools.append(open);
    }
    if (reviewing) return renderPerspectives(root, selection, tools, result, proof, controls);
    const card = el("article", null, "item-card");
    const context = el("div", null, "item-context");
    if (item.contexts.length > 1) {
      const select = el("select");
      select.dataset.action = "project";
      select.autocomplete = "off";
      select.setAttribute("aria-label", t.project);
      for (const c of item.contexts) select.add(new Option(projects.get(c.project), c.ref));
      select.value = selection.ref;
      select.addEventListener("change", () => controls.switchProject(select.value));
      context.append(el("span", t.project), select);
    } else context.append(el("span", t.project), el("strong", projects.get(project)));
    const title = el("h1", itemTitle(item));
    title.id = "item-title";
    title.tabIndex = -1;
    const facts = el("dl", null, "item-facts");
    function field(list, label, value) {
      const box = el("div"), dd = el("dd");
      if (typeof value === "string") dd.textContent = value;
      else dd.append(value);
      box.append(el("dt", label), dd);
      list.append(box);
    }
    field(facts, d.status, historical ? d.outcome[item.reason] : t[item.group]);
    if (item.stage) field(facts, t.stage, el("code", "factory:" + item.stage));
    if (!historical) field(facts, d.reason, t.reason[item.reason]);
    field(facts, t.next, historical ? d.none : proof?.next ?? t.actor[item.actor]);
    field(facts, t.assignment, t[item.assignment]);
    if (!historical || (item.reason !== "open" && item.since)) field(facts, historical ? d.ended : d.age, age(item.since));
    card.append(context, title);
    const decision = selection.source === "review";
    const restoreActions = decision ? showReview(card, selection, field) : actionBar(card, selection, offers);
    if (stamp) window.workspaceSecurity?.mount(card, { project, repo:item.repo, ref:selection.ref, stamp }, lang, () => load());
    if (!decision) card.append(facts);

    appendSource(card, item);
    if (proof) showPrEvidence(card, item, proof, root.querySelector(".pr-evidence")?.querySelector("details"));
    if (historical) card.append(el("p", item.reason === "open" ? d.reference : d.readOnly, "item-note"));
    else if (item.reason === "question") card.append(el("p", item.actions.includes("answer") ? t.answer : t.cannotAnswer, "item-note"));
    if (item.delegatedByMe) card.append(el("p", t.myJob, "item-note"));
    if (selection.source === "github")
      card.append(contributionPanel(project, null, selection.ref, load, item.type === "pr" && item.sourceRevision));

    const details = el("dl", null, "item-facts");
    if (item.since) field(details, historical && item.reason !== "open" ? d.ended : t.since, new Date(item.since).toLocaleString(lang));
    if (!historical && !decision) field(details, d.assignedBy, t[item.assignmentSource]);
    field(details, d.contexts, item.contexts.map(c => projects.get(c.project)).join(" · "));
    if (!decision) field(details, d.revision, item.sourceRevision ? el("code", item.sourceRevision) : d.revisionMissing);
    extra.append(el("h2", d.more), details);
    card.append(extra);

    const list = el("ul");
    for (const related of selection.related) {
      const current = related.contexts.find(c => c.project === project);
      for (const target of current ? [current] : related.contexts) {
        if (!projects.has(target.project)) continue;
        const row = el("li");
        const link = el("a", related.title || ref(related));
        link.dataset.action = "related";
        link.href = controls.url(target.ref);
        link.addEventListener("click", event => {
          if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          controls.open(target.ref);
        });
        row.append(el("span", [d.relation[related.relation], ref(related), projects.get(target.project)].join(" · ")), link);
        list.append(row);
      }
    }
    if (list.children.length) {
      const related = el("section", null, "item-related");
      related.append(el("h2", d.related), list);
      card.append(related);
    }
    root.replaceChildren(tools, result, card);
    return restoreActions;
  }
`;
