# Measure release rehearsal effort

Open **Time** in the [private rehearsal record](rehearsal-record.md). Measure the whole run, starting with candidate selection and ending when the worker records the result after teardown. Each participant reports their own work. The controller records elapsed time and the staging worker's wait interval independently.

## During a run

1. Start **Candidate selection** while checking the plan. Include work already done to select the candidate. You can correct your seconds later.
2. Time each activity once. **Setup** includes recurring server and configuration work. Record approvals, coordination, recovery including failed attempts, manual corrections and evidence collection even when another person does the work.
3. Stop your timer when leaving to do other work. It continues across closing the page, sign-out and reconnects until you stop it or the run ends. There is no activity tracking. If you left a timer running, correct the value before confirming.
4. Time substantive review and formal GitHub review separately. Count app switches for those reviews separately too. A switch to recover a stuck job or to collect evidence counts as routine coordination.
5. When **My Work** requests your time, return to **Time → Check your times and counts**. Include interruptions, repeated entries, failed attempts and all manual steps. Enter counts only, never the pasted content. Select **Confirm my complete effort**. If you did no work, explicitly tick the zero-time box and choose **Confirm zero effort**. Corrections require fresh confirmation. Your entry cannot approve a release.

Only the first guided run on the controller can exclude one-time onboarding. Report that time even if it took place before candidate selection. The report counts any subsequent onboarding entry as recurring setup. Include time spent resolving failures even if the retry worked. Preserve separate failed runs in the controller history.

## Read the private report

**Private effort report** is a draft with aggregate seconds and counts. It contains no names, run or issue identifiers, URLs, absolute timestamps, source content or receipt references. It stays private until separately reviewed and authorised for sharing. The separate review of the release summary does not cover this report.

| Measure | Calculation |
| --- | --- |
| Hands-on coordination | Selection, recurring setup, coordination, approvals, recovery, manual corrections and evidence collection summed across all participants |
| Human time | Hands-on coordination plus substantive review and formal GitHub review, across roles. One-time onboarding is listed separately. |
| Elapsed | Wall time from controller registration of the candidate through recorded completion. Register at selection to avoid counting time spent waiting on an unused draft. |
| Machine wait | Time between staging dispatch and recorded teardown, or the latest observation while still running. This can overlap human work. |
| External transitions | Routine and review app switches reported separately and in total |

Each assigned person, the initiator and any additional participant who logged time must confirm. A complete measurement requires reported selection, approval and review time. Live runs also require GitHub review time. Failed attempts require recovery time. A person who held more than one role confirms once. If an input changes, reopen the run and check for missing confirmations.

The proposed target is **at most 30 minutes on each of two consecutive, comparable live runs**. Neither run may require shell or SSH access, server or configuration edits, pasted commands, credentials, IDs, SHAs or evidence, routine app switches or idle monitoring. Formal review remains explicit.

The controller checks only the immediately preceding guided request. It must be visible to you, finished before the next request and match the reviewed scope. An intervening failed attempt cannot be skipped to find a convenient pair. Missing confirmations, an incomplete check, a changed scope or unavailable prior evidence keep the paired result pending. A recording can exercise every timing control but can never satisfy the live target.

Run `node --test runner/guided-effort.test.ts runner/rehearsal-record.test.ts` to check timing, privacy, correction, access withdrawal and comparison rules with isolated fixtures. Real operator effort and handoff quality require separate observation on an authorised installation.
