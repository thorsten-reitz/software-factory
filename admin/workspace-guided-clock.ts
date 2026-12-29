// The foreground clock lives only for the displayed task. Performance.now
// measures durations without sending event timestamps or input to the server.
export const GUIDED_CLOCK_JS = String.raw`
  function taskClock(now) {
    let start, deadline, total = 0;
    const segment = at => start === undefined ? 0 : Math.max(0,Math.min(deadline,at)-start);
    return {
      resume() {
        const at = now();
        total += segment(at);
        start = at;
        deadline = at+60000;
      },
      pause() {
        total += segment(now());
        start = undefined;
      },
      active:() => start !== undefined && now() < deadline,
      milliseconds:() => Math.ceil(total+segment(now())),
    };
  }
`;

export const GUIDED_TIMING_JS = String.raw`
  let timing, leaving;
  function resumeTiming() {
    if (!timing || suspended || sessionGuard.closed || document.hidden || !document.hasFocus() || !dialog.open) return;
    const paused = !timing.clock.active();
    timing.clock.resume();
    if (paused) timing.display();
  }
  function beginTiming(data) {
    const activity = data.guided?.activity;
    if (timing || !activity || data.effort.running || data.effort.finished || activePane === "effort") return;
    const label = dialog.querySelector("[data-clock]");
    label.dataset.autoTime = activity;
    label.hidden = false;
    const clock = taskClock(() => performance.now());
    function display() {
      const state = clock.active() ? l("Timing automatically","Automatische Zeitmessung") :
        l("Paused · interact to resume","Pausiert · bei Eingabe geht es weiter");
      const seconds = data.effort.own[activity]+Math.floor(clock.milliseconds()/1000);
      label.textContent = join(state,effortName(activity),effortTime(seconds));
    }
    timing = {data,clock,display,tick:setInterval(display,1000)};
    resumeTiming();
    display();
  }
  function takeTiming() {
    if (!timing) return;
    const {data,clock,tick} = timing;
    clearInterval(tick);
    timing = undefined;
    const milliseconds = clock.milliseconds();
    if (!milliseconds) return;
    return {run:data.record.run,token:data.token,body:{action:"measure",requestId:crypto.randomUUID(),
      base:data.version,subject:data.overview.version,guidedRevision:data.guided.revision,milliseconds}};
  }
  function leaveTask() {
    const sample = takeTiming();
    if (!sample || sessionGuard.closed || suspended) return;
    // A tab may go away immediately. Save only this observation, never
    // submit or retry a decision on behalf of a departing person.
    leaving = fetchData(sample.run,sample.body,sample.token).catch(() => {});
  }
  for (const event of ["pointerdown","keydown","wheel","touchmove"])
    dialog.addEventListener(event,resumeTiming,{capture:true,passive:true});
  window.addEventListener("focus",resumeTiming);
  window.addEventListener("blur",() => {
    timing?.clock.pause();
    timing?.display();
  });
  window.addEventListener("pagehide",leaveTask);
`;
