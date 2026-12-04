const STEPS = [
  {
    cmd: "pollhook -E workflow_run,pull_request -R acme/app",
    typeSpeed: 55, // ~18 characters a second, comfortable to read
    pauseBeforeOutput: 700,
    lines: [
      {
        html: '<span class="t-line t-out">[LOG] received event <span class="t-opened">&quot;ping&quot;</span></span>',
        delay: 500,
      },
      {
        html: '<span class="t-line t-out">[LOG] received event <span class="t-opened">&quot;workflow_run&quot;</span></span>',
        delay: 500,
      },
      {
        html: '<span class="t-line t-out">{&quot;action&quot;:&quot;completed&quot;,&quot;workflow_run&quot;:{&quot;id&quot;:1234567890,&quot;name&quot;:&quot;CI&quot;,</span>',
        delay: 300,
      },
      {
        html: '<span class="t-line t-out">&quot;conclusion&quot;:&quot;<span class="t-success">success</span>&quot;,&quot;head_sha&quot;:&quot;abc1234&quot;},</span>',
        delay: 120,
      },
      {
        html: '<span class="t-line t-out">&quot;repository&quot;:{&quot;full_name&quot;:&quot;acme/app&quot;}}</span>',
        delay: 700,
      },
      {
        html: '<span class="t-line t-out">[LOG] received event <span class="t-opened">&quot;pull_request&quot;</span></span>',
        delay: 500,
      },
      {
        html: '<span class="t-line t-out">{&quot;action&quot;:&quot;<span class="t-opened">opened</span>&quot;,&quot;pull_request&quot;:{&quot;number&quot;:42,</span>',
        delay: 300,
      },
      {
        html: '<span class="t-line t-out">&quot;title&quot;:&quot;Add retry to the uploader&quot;},</span>',
        delay: 120,
      },
      {
        html: '<span class="t-line t-out">&quot;repository&quot;:{&quot;full_name&quot;:&quot;acme/app&quot;}}</span>',
        delay: 800,
      },
    ],
    pauseAfter: 3000,
  },
];

function getFinalHtml() {
  return [
    '<span class="t-line"><span class="t-prompt">$ </span><span class="t-cmd">pollhook -E workflow_run,pull_request -R acme/app</span></span>',
    '<span class="t-line t-out">[LOG] received event <span class="t-opened">&quot;ping&quot;</span></span>',
    '<span class="t-line t-out">[LOG] received event <span class="t-opened">&quot;workflow_run&quot;</span></span>',
    '<span class="t-line t-out">{&quot;action&quot;:&quot;completed&quot;,&quot;workflow_run&quot;:{&quot;id&quot;:1234567890,&quot;name&quot;:&quot;CI&quot;,</span>',
    '<span class="t-line t-out">&quot;conclusion&quot;:&quot;<span class="t-success">success</span>&quot;,&quot;head_sha&quot;:&quot;abc1234&quot;},</span>',
    '<span class="t-line t-out">&quot;repository&quot;:{&quot;full_name&quot;:&quot;acme/app&quot;}}</span>',
    '<span class="t-line t-out">[LOG] received event <span class="t-opened">&quot;pull_request&quot;</span></span>',
    '<span class="t-line t-out">{&quot;action&quot;:&quot;<span class="t-opened">opened</span>&quot;,&quot;pull_request&quot;:{&quot;number&quot;:42,</span>',
    '<span class="t-line t-out">&quot;title&quot;:&quot;Add retry to the uploader&quot;},</span>',
    '<span class="t-line t-out">&quot;repository&quot;:{&quot;full_name&quot;:&quot;acme/app&quot;}}</span>',
    '<span class="cursor" aria-hidden="true"></span>',
  ].join("\n");
}

(function initTerminal() {
  const terminal = document.getElementById("demo-terminal");
  if (!terminal) return;

  const codeEl = terminal.querySelector(".terminal-screen code");
  const replayBtn = terminal.querySelector(".terminal-replay");
  const isRecord = window.location.search.includes("record");
  const prefersReduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let currentRunId = 0;
  let isRunning = false;

  function sleep(ms, runId) {
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (runId !== currentRunId) reject(new Error("cancelled"));
        else resolve();
      }, ms);
    });
  }

  function finishDemo() {
    isRunning = false;
    if (isRecord) {
      window.__demoDone = true;
      document.body.classList.add("done");
    }
  }

  function showFinalState() {
    currentRunId += 1;
    codeEl.innerHTML = getFinalHtml();
    finishDemo();
  }

  async function playAnimation() {
    const runId = ++currentRunId;
    isRunning = true;
    codeEl.innerHTML = "";

    try {
      for (let i = 0; i < STEPS.length; i++) {
        const step = STEPS[i];

        const line = document.createElement("span");
        line.className = "t-line";
        line.innerHTML =
          '<span class="t-prompt">$ </span><span class="t-cmd"></span><span class="cursor" aria-hidden="true"></span>';
        codeEl.appendChild(line);

        const cmdSpan = line.querySelector(".t-cmd");
        const cursor = line.querySelector(".cursor");

        for (let c = 0; c < step.cmd.length; c++) {
          cmdSpan.textContent += step.cmd[c];
          await sleep(step.typeSpeed, runId);
        }

        cursor.remove();

        if (step.pauseBeforeOutput) {
          await sleep(step.pauseBeforeOutput, runId);
        }

        if (step.outputHtml) {
          codeEl.appendChild(document.createTextNode("\n"));
          const temp = document.createElement("div");
          temp.innerHTML = step.outputHtml;
          while (temp.firstChild) {
            codeEl.appendChild(temp.firstChild);
          }
        }

        if (step.lines) {
          for (const l of step.lines) {
            codeEl.appendChild(document.createTextNode("\n"));
            const temp = document.createElement("div");
            temp.innerHTML = l.html;
            while (temp.firstChild) {
              codeEl.appendChild(temp.firstChild);
            }
            await sleep(l.delay, runId);
          }
        }

        codeEl.appendChild(document.createTextNode("\n"));

        if (step.pauseAfter) {
          await sleep(step.pauseAfter, runId);
        }
      }

      const endCursor = document.createElement("span");
      endCursor.className = "cursor";
      endCursor.setAttribute("aria-hidden", "true");
      codeEl.appendChild(endCursor);

      finishDemo();

      if (!isRecord) {
        await sleep(5000, runId);
        playAnimation();
      }
    } catch {
      // Stopped by skip or reset
    }
  }

  if (replayBtn) {
    replayBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      playAnimation();
    });
  }

  terminal.addEventListener("click", (e) => {
    if (replayBtn && (e.target === replayBtn || replayBtn.contains(e.target))) return;
    if (isRunning) {
      showFinalState();
    }
  });

  if (prefersReduced) {
    showFinalState();
    return;
  }

  if (isRecord) {
    playAnimation();
  } else {
    codeEl.innerHTML = "";
    let started = false;
    const observer = new IntersectionObserver(
      (entries) => {
        if (started || !entries.some((entry) => entry.isIntersecting)) return;
        started = true;
        observer.disconnect();
        playAnimation();
      },
      { threshold: 0.25 },
    );
    observer.observe(terminal);
  }
})();
