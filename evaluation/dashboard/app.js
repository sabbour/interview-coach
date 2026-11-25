const refreshButton = document.querySelector('#refresh-button');
const connection = document.querySelector('.connection');
const connectionIndicator = document.querySelector('#connection-indicator');
const connectionLabel = document.querySelector('#connection-label');
const updatedAt = document.querySelector('#updated-at');
const preflightPanel = document.querySelector('#preflight-panel');
const preflightCopy = document.querySelector('#preflight-copy');
const preflightBlockers = document.querySelector('#preflight-blockers');
const snapshotMessage = document.querySelector('#snapshot-message');
const runIdentity = document.querySelector('#run-identity');
const runStatus = document.querySelector('#run-status');
const runProgress = document.querySelector('#run-progress');
const runProgressMeter = document.querySelector('#run-progress-meter');
const runProgressCopy = document.querySelector('#run-progress-copy');
const metrics = document.querySelector('#overview-metrics');
const scoreMetrics = document.querySelector('#score-metrics');
const occupancySummary = document.querySelector('#occupancy-summary');
const workerLanes = document.querySelector('#worker-lanes');
const scenarioSummary = document.querySelector('#scenario-summary');
const scenarioRows = document.querySelector('#scenario-rows');
const connectionMessage = document.querySelector('#connection-message');
let lastConnectionState = 'loading';
let timer = 0;

const labels = {
  blocked: 'Awaiting configuration',
  ready: 'Ready',
  running: 'Live run',
  awaiting_copilot: 'Waiting for responses',
  completed: 'Completed',
  completed_with_failures: 'Completed with failures',
  interrupted: 'Checkpoint found',
  pending: 'Not started',
  waiting: 'Waiting',
  failed: 'Failed',
  state_error: 'State unavailable',
};

function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function appendMetric(label, value, detail = '') {
  const wrapper = element('div', 'metric');
  wrapper.append(element('dt', '', label));
  const reading = element('dd', '', value);
  if (detail) reading.append(element('small', '', ` ${detail}`));
  wrapper.append(reading);
  metrics.append(wrapper);
}

function appendScoreMetric(label, summary) {
  const wrapper = element('div', 'score-metric');
  wrapper.append(element('dt', '', label));
  const reading = element('dd', '', summary.average === null
    ? 'Not scored'
    : `${summary.average.toFixed(1)} / 10`);
  reading.append(element('small', 'score-count', `n=${summary.count}`));
  wrapper.append(reading);
  scoreMetrics.append(wrapper);
}

function formatUpdated(value) {
  if (!value) return 'No checkpoint yet';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 'Checkpoint saved' : parsed.toLocaleTimeString();
}

function formatElapsed(seconds) {
  return Number.isInteger(seconds) && seconds >= 0
    ? `${seconds.toLocaleString()} s`
    : 'Unavailable';
}

function formatPhaseStart(value) {
  if (!value) return 'Unavailable';
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? 'Unavailable' : parsed.toLocaleTimeString();
}

function secondsSince(value) {
  if (!value) return null;
  const parsed = new Date(value).getTime();
  const now = Date.now();
  return Number.isFinite(parsed) && parsed <= now
    ? Math.floor((now - parsed) / 1000)
    : null;
}

function renderPreflight(snapshot) {
  const blockers = Array.isArray(snapshot.preflight?.blockers) ? snapshot.preflight.blockers : [];
  preflightPanel.hidden = snapshot.preflight?.ready !== false;
  if (preflightPanel.hidden) return;
  const hasEndpoint = blockers.some((item) => item.includes('Foundry endpoint is missing'));
  const hasDeployment = blockers.some((item) => item.includes('Foundry deployment is missing'));
  preflightCopy.textContent = hasEndpoint || hasDeployment
    ? 'A live evaluation is blocked until the Foundry connection is configured.'
    : 'Preflight found a blocker. Resolve it before starting a live evaluation.';
  preflightBlockers.replaceChildren();
  for (const blocker of blockers) preflightBlockers.append(element('li', '', blocker));
}

function renderMetrics(snapshot) {
  const data = snapshot.metrics;
  metrics.replaceChildren();
  appendMetric('Scenarios', String(data.totalScenarios));
  appendMetric('Running', String(data.runningScenarios));
  appendMetric('Waiting for input', String(data.waitingScenarios));
  appendMetric('Completed scenarios', String(data.completedScenarios));
  appendMetric('Failed scenarios', String(data.failedScenarios));
  appendMetric('Turns completed', String(data.completedTurns));
  appendMetric('Turns failed', String(data.failedTurns));
  const decision = data.decisionTraceCounts;
  const decisionDetails = `${decision.called} called · ${decision.cached} cached · ${decision.not_called} not called · ${decision.failed} failed · ${decision.unavailable} unavailable`;
  appendMetric(
    'Decision API evidence',
    snapshot.run?.decisionEnabled ? 'Configured enabled' : 'Configured disabled',
    decisionDetails,
  );
}

function renderScoreMetrics(snapshot) {
  const scores = snapshot.metrics.scores;
  scoreMetrics.replaceChildren();
  appendScoreMetric('Interviewer focus selection', scores.interviewerFocusSelection);
  appendScoreMetric('Role relevance', scores.roleRelevance);
  appendScoreMetric('Company relevance', scores.companyRelevance);
  appendScoreMetric('Selected-focus relevance', scores.selectedFocusRelevance);
  appendScoreMetric('Question quality', scores.questionQuality);
  appendScoreMetric('Coach guidance', scores.coachGuidance);
  appendScoreMetric('Coach feedback', scores.coachFeedback);
  appendScoreMetric('Transcript', scores.transcript);
}

function renderRunProgress(snapshot) {
  const progress = snapshot.progress;
  runProgress.hidden = !progress;
  if (!progress) return;

  const total = progress.total;
  runProgressMeter.max = total ?? 1;
  if (total === null) {
    runProgressMeter.removeAttribute('value');
    runProgressCopy.textContent = `${progress.completed} base answers complete · total unknown`;
    runProgressMeter.setAttribute('aria-label', `${progress.completed} base answers complete; total unknown`);
  } else {
    runProgressMeter.value = Math.min(progress.completed, total);
    runProgressCopy.textContent = `${progress.completed} of ${total} base answers completed`;
    runProgressMeter.setAttribute('aria-label', `Base-answer progress: ${progress.completed} of ${total}`);
  }
}

function renderLanes(snapshot) {
  occupancySummary.textContent =
    `${snapshot.metrics.activeConcurrency} of ${snapshot.metrics.concurrencyLimit} workers occupied`;
  workerLanes.replaceChildren();
  for (const lane of snapshot.lanes) {
    const item = element('li', 'worker-lane');
    item.dataset.occupied = String(lane.occupied);
    const heading = element('div', 'lane-heading');
    heading.append(element('span', 'lane-name', `Worker ${lane.number}`));
    heading.append(element('span', 'lane-occupancy', lane.occupied ? 'Occupied' : 'Available'));
    item.append(heading);
    if (lane.scenario) {
      const sourceScenario = snapshot.scenarios.find(({ id }) => id === lane.scenario.id);
      const phaseStartedAt = lane.scenario.activePhaseStartedAt
        ?? sourceScenario?.activePhaseStartedAt
        ?? (sourceScenario?.status === 'waiting' ? sourceScenario.updatedAt : null);
      const elapsedSeconds = lane.scenario.elapsedSeconds
        ?? sourceScenario?.elapsedSeconds
        ?? secondsSince(phaseStartedAt);
      item.append(element('div', 'lane-role', lane.scenario.role));
      item.append(element('div', 'lane-detail', `${lane.scenario.id} · ${lane.scenario.stage}`));
      if (lane.scenario.activePhase) {
        item.append(element('div', 'lane-detail', `Active CLI phase: ${lane.scenario.activePhase}`));
      }
      item.append(element('div', 'lane-detail', lane.scenario.currentActivity));
      item.append(element('div', 'lane-detail', `Phase started ${formatPhaseStart(phaseStartedAt)}`));
      item.append(element('div', 'lane-detail', `Elapsed ${formatElapsed(elapsedSeconds)}`));
      const checkpointAge = lane.scenario.lastCheckpointAgeSeconds
        ?? sourceScenario?.lastCheckpointAgeSeconds
        ?? secondsSince(sourceScenario?.updatedAt);
      if (checkpointAge !== null) {
        item.append(element('div', 'lane-detail', `Checkpoint age ${formatElapsed(checkpointAge)}`));
      }
      const waitingReason = lane.scenario.waitingReason
        ?? sourceScenario?.waitingReason
        ?? (sourceScenario?.status === 'waiting' ? sourceScenario.currentActivity : null);
      if (waitingReason) {
        item.append(element('div', 'lane-detail', waitingReason));
      }
      if (lane.scenario.stalled) {
        item.append(element('div', 'stalled-warning', 'Stalled · checkpoint is stale'));
      }
    } else {
      item.append(element('div', 'lane-role', 'No active scenario'));
      item.append(element('div', 'lane-detail', 'Worker slot is available.'));
    }
    workerLanes.append(item);
  }
}

function renderFocus(checks) {
  const list = element('ul', 'focus-list');
  if (!checks.length) {
    list.append(element('li', 'focus-empty', 'Not scored'));
    return list;
  }
  for (const check of checks) {
    const item = element('li');
    const scoreText = check.status === 'scored'
      ? `${check.score.toFixed(1)} / 10${check.classification ? ` · ${check.classification.replaceAll('_', ' ')}` : ''}`
      : check.status === 'pending'
        ? 'Awaiting score'
        : check.status === 'unavailable' ? 'Score unavailable' : 'Not scored';
    const score = element('span', 'focus-score', `Question ${check.position} · ${scoreText}`);
    score.dataset.status = check.status;
    item.append(score);
    const answer = check.answerStatus === 'answered'
      ? 'Answer submitted'
      : check.answerStatus === 'waiting'
        ? 'Waiting for answer'
        : 'Not answered';
    item.append(element('span', 'answer-state', answer));
    list.append(item);
  }
  return list;
}

function renderTranscriptJudgment(judgment) {
  const summary = judgment.status === 'scored'
    ? `${judgment.score.toFixed(1)} / 10`
    : judgment.status === 'pending'
      ? 'Awaiting score'
      : judgment.status === 'unavailable'
        ? 'Score unavailable'
        : 'Not scored';
  const item = element('span', 'transcript-judgment', `Transcript · ${summary}`);
  item.dataset.status = judgment.status;
  return item;
}

function renderErrors(causes) {
  if (!causes.length) return element('span', 'error-empty', 'No failure cause recorded');
  const list = element('ul', 'error-list');
  for (const failure of causes) {
    const item = element('li');
    item.append(element('strong', 'failure-operation', failure.operation));
    if (failure.count > 1) item.append(document.createTextNode(` · ${failure.count} occurrences`));
    item.append(element('span', 'failure-cause', failure.cause));
    list.append(item);
  }
  return list;
}

function renderScenarioProgress(scenario) {
  if (!scenario.progress) return null;
  const progress = scenario.progress;
  const total = progress.total;
  const wrapper = element('div', 'row-progress');
  const meter = document.createElement('progress');
  meter.max = total ?? 1;
  meter.setAttribute('aria-label', total === null
    ? `${scenario.role}: ${progress.completed} base answers complete; total unknown`
    : `${scenario.role}: ${progress.completed} of ${total} base answers complete`);
  const copy = total === null
    ? `${progress.completed} answers · total unknown`
    : `${progress.completed} of ${total} answers`;
  if (total === null) meter.removeAttribute('value');
  else meter.value = Math.min(progress.completed, total);
  wrapper.append(meter, element('span', 'row-progress-copy', copy));
  return wrapper;
}

function renderRecommendations(label, status, recommendations) {
  const section = element('section', 'output-recommendations');
  section.append(element('h5', 'recommendation-title', label));
  const allowedStatuses = ['pending', 'not_scored', 'none', 'available', 'unavailable'];
  const safeStatus = allowedStatuses.includes(status) ? status : 'not_scored';
  section.dataset.status = safeStatus;
  const items = Array.isArray(recommendations) ? recommendations : [];
  if (safeStatus !== 'available' || !items.length) {
    const copy = safeStatus === 'pending'
      ? 'Recommendations pending.'
      : safeStatus === 'none'
        ? 'The judge returned no recommendations.'
        : safeStatus === 'unavailable'
          ? 'Recommendation data is unavailable; unsafe or invalid fields were withheld.'
          : 'No saved recommendation judgment.';
    section.append(element('p', 'recommendation-state', copy));
    return section;
  }

  const list = element('ol', 'recommendation-list');
  for (const recommendation of items) {
    const item = document.createElement('li');
    item.append(element(
      'p',
      'recommendation-meta',
      `Rank ${recommendation.rank} · ${recommendation.target} · ${recommendation.support}`,
    ));
    const proposedChange = element('p', 'output-copy');
    proposedChange.append(element('strong', 'output-label', 'Proposed change · '));
    proposedChange.append(document.createTextNode(recommendation.proposedChange));
    item.append(proposedChange);

    const evidence = element('p', 'output-copy');
    evidence.append(element('strong', 'output-label', 'Evidence refs · '));
    const refs = Array.isArray(recommendation.evidenceRefs) ? recommendation.evidenceRefs : [];
    evidence.append(document.createTextNode(refs.length ? refs.join(', ') : 'None recorded.'));
    if (recommendation.evidenceRefsWithheld > 0) {
      evidence.append(document.createTextNode(` · ${recommendation.evidenceRefsWithheld} withheld for privacy.`));
    }
    item.append(evidence);
    list.append(item);
  }
  section.append(list);
  return section;
}

function decisionTraceText(trace) {
  const statusLabels = {
    called: 'API call succeeded',
    cached: 'Cached result used',
    not_called: 'Not called',
    failed: 'Call failed',
    unavailable: 'Unavailable',
  };
  const pieces = [statusLabels[trace.status] ?? 'Evidence unavailable'];
  if (trace.source) pieces.push(`source ${trace.source}`);
  if (trace.operation) pieces.push(`operation ${trace.operation}`);
  if (trace.durationMs !== null) pieces.push(`${trace.durationMs.toLocaleString()} ms`);
  if (trace.startedAt) pieces.push(`started ${formatPhaseStart(trace.startedAt)}`);
  if (trace.endedAt) pieces.push(`ended ${formatPhaseStart(trace.endedAt)}`);
  if (trace.errorCode) pieces.push(`error ${trace.errorCode}`);
  return pieces.join(' · ');
}

function renderQuestionOutputs(scenario, openOutputIds) {
  if (!Array.isArray(scenario.questionOutputs)) return null;
  const outputs = scenario.questionOutputs;
  const details = document.createElement('details');
  details.className = 'output-details';
  details.dataset.outputScenario = scenario.id;
  details.open = openOutputIds.has(scenario.id);
  const summary = element(
    'summary',
    'output-summary',
    outputs.length ? `View question, answer and judge details · ${outputs.length}` : 'View judge details',
  );
  summary.dataset.focusKey = 'output-summary';
  details.append(summary);
  details.append(renderRecommendations(
    'Transcript judge recommendations',
    scenario.transcriptRecommendationsStatus,
    scenario.transcriptRecommendations,
  ));
  if (!outputs.length) return details;

  const list = element('ol', 'output-list');
  for (const output of outputs) {
    const item = document.createElement('li');
    item.append(element(
      'h4',
      'output-heading',
      `${output.type === 'followup' ? 'Probe follow-up question' : 'Base question'} ${output.position}`,
    ));

    const question = element('p', 'output-copy');
    question.append(element('strong', 'output-label', 'Question · '));
    question.append(document.createTextNode(output.questionSnippet ?? 'Not generated yet.'));
    item.append(question);

    const answer = element('p', 'output-copy');
    answer.append(element('strong', 'output-label', 'Answer · '));
    answer.append(document.createTextNode(output.answerSnippet
      ?? (output.answerStatus === 'waiting' ? 'Waiting for candidate input.' : 'No answer has been saved.')));
    item.append(answer);

    const answerState = output.answerStatus === 'answered'
      ? 'Answered'
      : output.answerStatus === 'waiting' ? 'Waiting for answer' : 'Not answered';
    const answerStateElement = element('p', 'output-state', `Answer state · ${answerState}`);
    answerStateElement.dataset.status = output.answerStatus;
    item.append(answerStateElement);

    const judgments = element('ul', 'output-judgments');
    const appendJudgment = (label, status, score, detail = '') => {
      const value = status === 'scored'
        ? `${score.toFixed(1)} / 10${detail ? ` · ${detail}` : ''}`
        : status === 'unknown'
          ? 'Unknown · no usable company evidence'
        : status === 'pending'
          ? 'Awaiting score'
          : status === 'unavailable'
            ? 'Score unavailable'
            : 'Not scored';
      const entry = element('li', 'output-judgment');
      entry.dataset.status = status;
      entry.append(element('span', 'judgment-label', label));
      entry.append(element('span', 'judgment-value', value));
      judgments.append(entry);
    };
    appendJudgment(
      'Interviewer focus selection',
      output.focusStatus,
      output.focusScore,
      output.focusClassification?.replaceAll('_', ' ') ?? '',
    );
    appendJudgment(
      'Role relevance',
      output.roleRelevanceStatus,
      output.roleRelevanceScore,
      output.roleRelevanceClassification?.replaceAll('_', ' ') ?? '',
    );
    appendJudgment(
      'Company relevance',
      output.companyRelevanceStatus,
      output.companyRelevanceScore,
      output.companyRelevanceClassification?.replaceAll('_', ' ') ?? '',
    );
    appendJudgment(
      'Selected-focus relevance',
      output.selectedFocusRelevanceStatus,
      output.selectedFocusRelevanceScore,
      output.selectedFocusRelevanceClassification?.replaceAll('_', ' ') ?? '',
    );
    appendJudgment('Question quality', output.questionStatus, output.questionScore);
    appendJudgment('Coach guidance', output.coachGuidanceStatus, output.coachGuidanceScore);
    appendJudgment('Coach feedback', output.coachFeedbackStatus, output.coachFeedbackScore);
    item.append(judgments);
    const anchorCoverage = output.coachCoveredAnchorCount === null
      ? ''
      : ` · rubric anchors covered ${output.coachCoveredAnchorCount}/${output.decisionAnchorCount ?? '?'}`;
    if (anchorCoverage) {
      item.append(element('p', 'output-state', `Coach observation${anchorCoverage}`));
    }
    const decisionTrace = element(
      'p',
      'output-state decision-trace',
      `Decision API · ${decisionTraceText(output.decisionTrace)}`,
    );
    decisionTrace.dataset.status = output.decisionTrace.status;
    item.append(decisionTrace);
    item.append(renderRecommendations(
      'Question judge recommendations',
      output.recommendationsStatus,
      output.recommendations,
    ));
    if (output.coachGuidanceStatus !== 'not_started') {
      const guidance = element('p', 'output-copy');
      guidance.append(element('strong', 'output-label', 'Before answer · Coach guidance · '));
      guidance.append(document.createTextNode(output.coachGuidanceSnippet
        ?? (output.coachGuidanceStatus === 'pending'
          ? 'Guidance score pending.'
          : output.coachGuidanceStatus === 'scored'
            ? 'The completed guidance was empty.'
            : 'Unavailable.')));
      item.append(guidance);
    }
    if (output.coachFeedbackStatus !== 'not_started') {
      const strength = element('p', 'output-copy');
      strength.append(element('strong', 'output-label', 'Coach · strength · '));
      strength.append(document.createTextNode(output.coachFeedbackStrengthSnippet
        ?? (output.coachFeedbackStatus === 'pending' ? 'Feedback score pending.' : 'Unavailable.')));
      item.append(strength);

      const improvement = element('p', 'output-copy');
      improvement.append(element('strong', 'output-label', 'Coach · improvement · '));
      improvement.append(document.createTextNode(output.coachFeedbackImprovementSnippet
        ?? (output.coachFeedbackStatus === 'pending' ? 'Feedback score pending.' : 'Unavailable.')));
      item.append(improvement);
    }
    list.append(item);
  }
  details.append(list);
  return details;
}

function renderScenarios(scenarios) {
  const activeElement = document.activeElement;
  const activeDetails = scenarioRows.contains(activeElement)
    ? activeElement.closest('details[data-output-scenario]')
    : null;
  const focusedScenarioId = activeDetails?.dataset.outputScenario ?? null;
  const focusedKey = activeElement?.dataset.focusKey ?? null;
  const openOutputIds = new Set(
    [...scenarioRows.querySelectorAll('details[data-output-scenario][open]')]
      .map((details) => details.dataset.outputScenario),
  );
  scenarioRows.replaceChildren();
  for (const scenario of scenarios) {
    const row = document.createElement('tr');
    const identity = element('td');
    identity.append(element('span', 'scenario-id', scenario.id));
    identity.append(element('span', 'scenario-role', scenario.role));
    identity.append(element('span', 'scenario-company', scenario.company ?? 'Company not specified'));
    row.append(identity);

    const stage = element('td');
    stage.append(element('span', '', scenario.stage));
    if (scenario.activePhase) {
      stage.append(element('span', 'stage-activity', `Active CLI phase: ${scenario.activePhase}`));
    }
    stage.append(element('span', 'stage-activity', scenario.currentActivity));
    const decision = scenario.decisionTraceCounts;
    stage.append(element(
      'span',
      'timing-detail',
      `Decision · ${decision.called} called · ${decision.cached} cached · ${decision.not_called} not called · ${decision.failed} failed · ${decision.unavailable} unavailable`,
    ));
    const phaseStartedAt = scenario.activePhaseStartedAt
      ?? (scenario.status === 'waiting' ? scenario.updatedAt : null);
    const elapsedSeconds = scenario.elapsedSeconds ?? secondsSince(phaseStartedAt);
    const checkpointAge = scenario.lastCheckpointAgeSeconds ?? secondsSince(scenario.updatedAt);
    const waitingReason = scenario.waitingReason
      ?? (scenario.status === 'waiting' ? scenario.currentActivity : null);
    stage.append(element('span', 'timing-detail', `Phase started ${formatPhaseStart(phaseStartedAt)}`));
    stage.append(element('span', 'timing-detail', `Elapsed ${formatElapsed(elapsedSeconds)}`));
    stage.append(element(
      'span',
      'timing-detail',
      checkpointAge === null
        ? 'Checkpoint age unavailable'
        : `Last checkpoint ${formatElapsed(checkpointAge)} ago`,
    ));
    stage.append(element('span', 'timing-detail', `Waiting reason: ${waitingReason ?? 'None'}`));
    stage.append(element(
      'span',
      scenario.stalled ? 'stalled-warning' : 'timing-detail',
      `Stalled: ${scenario.stalled ? 'Yes · checkpoint stale' : 'No'}`,
    ));
    row.append(stage);

    const statusCell = element('td');
    const status = element('span', 'row-status', labels[scenario.status] ?? scenario.status);
    status.dataset.status = scenario.status;
    statusCell.append(status);
    row.append(statusCell);

    const turns = element('td');
    turns.append(element('span', 'turn-count', `${scenario.completedTurns} completed`));
    turns.append(element(
      'span',
      'turn-count failed',
      `${scenario.failedTurns} failed`,
    ));
    const progress = renderScenarioProgress(scenario);
    if (progress) turns.append(progress);
    row.append(turns);

    const focus = element('td');
    focus.append(renderFocus(scenario.focusChecks));
    if (scenario.transcriptJudgment) {
      focus.append(renderTranscriptJudgment(scenario.transcriptJudgment));
    }
    const outputs = renderQuestionOutputs(scenario, openOutputIds);
    if (outputs) focus.append(outputs);
    row.append(focus);

    const errors = element('td');
    errors.append(renderErrors(scenario.failureCauses));
    row.append(errors);
    scenarioRows.append(row);
  }

  if (focusedScenarioId && focusedKey) {
    const details = [...scenarioRows.querySelectorAll('details[data-output-scenario]')]
      .find((item) => item.dataset.outputScenario === focusedScenarioId);
    const target = [...(details?.querySelectorAll('[data-focus-key]') ?? [])]
      .find((item) => item.dataset.focusKey === focusedKey);
    target?.focus({ preventScroll: true });
  }
}

function render(snapshot) {
  connection.dataset.phase = snapshot.phase;
  connectionIndicator.dataset.phase = snapshot.phase;
  connectionLabel.textContent = labels[snapshot.phase] ?? 'Run snapshot';
  updatedAt.textContent = `Updated ${new Date(snapshot.generatedAt).toLocaleTimeString()}`;
  snapshotMessage.textContent = snapshot.message;
  runIdentity.textContent = snapshot.run
    ? `${snapshot.run.variant} · ${snapshot.run.scenarioSet ?? 'v1'} · ${snapshot.run.id} · started ${new Date(snapshot.run.startedAt).toLocaleString()} · elapsed ${formatElapsed(snapshot.run.elapsedSeconds ?? secondsSince(snapshot.run.startedAt))}`
    : 'Scenario catalog · no run selected';
  runStatus.textContent = labels[snapshot.run?.status ?? snapshot.phase] ?? snapshot.phase;
  runStatus.dataset.status = snapshot.run?.status ?? snapshot.phase;
  scenarioSummary.textContent = snapshot.mode === 'catalog'
    ? `${snapshot.metrics.totalScenarios} configured synthetic scenarios · progress is not simulated`
    : `${snapshot.metrics.totalScenarios} scenarios · latest checkpoint ${formatUpdated(
      snapshot.scenarios
        .map((scenario) => scenario.updatedAt)
        .filter(Boolean)
        .sort((left, right) => Date.parse(right) - Date.parse(left))[0] ?? null,
    )}`;
  renderPreflight(snapshot);
  renderMetrics(snapshot);
  renderScoreMetrics(snapshot);
  renderRunProgress(snapshot);
  renderLanes(snapshot);
  renderScenarios(snapshot.scenarios);
  if (lastConnectionState !== 'connected') {
    connectionMessage.textContent = '';
    connectionMessage.setAttribute('aria-live', 'off');
  }
  lastConnectionState = 'connected';
}

async function refresh() {
  refreshButton.disabled = true;
  refreshButton.textContent = 'Refreshing…';
  try {
    const response = await fetch('/api/snapshot', {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) throw new Error('Snapshot request failed');
    const snapshot = await response.json();
    if (snapshot.schemaVersion !== 'interview-coach-dashboard/v1') {
      throw new Error('Snapshot format is not supported');
    }
    render(snapshot);
  } catch {
    if (lastConnectionState !== 'offline') {
      connectionMessage.textContent = 'The dashboard cannot read the latest snapshot. Check that the local evaluation server is running.';
      connectionMessage.setAttribute('aria-live', 'polite');
    }
    connectionLabel.textContent = 'Connection lost';
    connection.dataset.phase = 'blocked';
    lastConnectionState = 'offline';
  } finally {
    refreshButton.disabled = false;
    refreshButton.textContent = 'Refresh now';
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, 2000);
  }
}

refreshButton.addEventListener('click', () => {
  window.clearTimeout(timer);
  void refresh();
});

void refresh();
