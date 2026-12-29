# Measure release rehearsal effort

Work through **Current step** in the [private rehearsal record](rehearsal-record.md). The browser estimates your time on assigned tasks automatically. At the end, open **Time** to check your own figures. The controller measures elapsed time and the staging worker's wait interval independently.

## What the browser times

| Assigned task | Time category |
| --- | --- |
| Operator inspects the candidate and requests the run | Candidate selection |
| Project owner checks and grants permissions | Approvals |
| Independent reviewer checks answers and decides on edits | Review |
| Operator reconciles a cleanup problem | Recovery and failed attempts |

Timing follows the task through **Current step** and **Evidence**. It stops at handover or completion. Waiting for a build or another person adds no automatic effort. Opening **Time**, closing the dialog, switching tabs or leaving the window pauses timing. After 60 seconds without interaction, timing pauses until you interact again. If you spent longer reading, adjust your estimate before confirming.

The browser sends durations when you act on a task, open **Time**, refresh or leave. It keeps individual interaction events and their contents out of the timing record. A crash or failed save can leave a gap. Reopen the run and check the saved figures. Earlier confirmations stay as recorded.

## Complete your entry

1. For work outside the timed tasks, choose an activity under **Time** and select **Start manual timer**, or enter seconds later. A manual timer takes precedence and continues across closing the page, signing out and reconnecting until you stop it or the run ends. Stop it before changing tasks.
2. Under **Time → Check your times and counts**, include earlier candidate selection, recurring setup, coordination, recovery, corrections and evidence collection. Count each second once. Include interruptions, repeated entries and failed attempts. Enter counts only, never the pasted content.
3. Record **Formal GitHub review** separately from the automatically timed **Review**. Count app switches for reviews separately too. Switching apps to recover a stuck job or collect evidence counts as routine coordination.
4. Select **Confirm my complete effort**. If you actually did no work, tick the zero-time box and choose **Confirm zero effort**. If you worked but see zero, enter the missing seconds first. Corrections require fresh confirmation. Your entry cannot approve a release.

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

Run `node --test runner/guided-*.test.ts runner/rehearsal-record.test.ts` to check timing, privacy, correction, access withdrawal and comparison rules with isolated fixtures. Linux CI runs the browser checks. Real operator effort and handoff quality require separate observation on an authorised installation.
