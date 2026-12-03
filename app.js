(function () {
  'use strict';

  const CS = window.CareerScheduler;

  const state = {
    step: 1,
    presenters: [],
    editingPresenterId: null,
    sessions: 1,
    tolerance: 0,
    seed: 42,

    masterCsv: null, // { headers, rows, filename }
    masterColMap: null,
    students: [],

    surveyCsv: null, // { headers, rows, filename }
    surveyColMap: null,
    surveyResponses: [],

    manualLinks: {}, // responseId -> studentId
    ignoredResponses: {}, // responseId -> true
    topicMap: {}, // rawSurveyChoice -> presenterTopic

    matchResult: null,
    schedule: null,
    activeSessionTab: 1,
    resultsView: 'rooms', // 'rooms' | 'students'
    searchQuery: ''
  };

  // ---------- DOM Helpers ----------
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showAlert(msg, type = 'info') {
    const el = $('globalAlert');
    if (!msg) {
      el.className = 'alert hidden';
      el.textContent = '';
      return;
    }
    el.className = `alert alert-${type}`;
    el.textContent = msg;
  }

  function goToStep(stepNum) {
    state.step = stepNum;
    document.querySelectorAll('.step-tab').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.step) === stepNum);
    });
    document.querySelectorAll('.step-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `step-${stepNum}`);
    });
    showAlert('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function downloadFile(filename, content, mime = 'text/csv;charset=utf-8;') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }

  // ---------- Step 1: Presenters & Settings ----------
  function renderPresenters() {
    const tbody = $('presentersTbody');
    const empty = $('presentersEmpty');

    if (state.presenters.length === 0) {
      tbody.innerHTML = '';
      empty.classList.remove('hidden');
    } else {
      empty.classList.add('hidden');
      tbody.innerHTML = state.presenters
        .map((p) => {
          const capText = p.maxCapacity ? escapeHtml(p.maxCapacity) : '<span class="muted">Auto (Even)</span>';
          return `
            <tr>
              <td><strong>${escapeHtml(p.topic)}</strong></td>
              <td>${escapeHtml(p.presenter)}</td>
              <td>${escapeHtml(p.room || '—')}</td>
              <td>${capText}</td>
              <td class="col-actions">
                <button class="btn btn-small btn-secondary" data-edit-presenter="${escapeHtml(p.id)}" type="button">Edit</button>
                <button class="btn btn-danger-outline" data-del-presenter="${escapeHtml(p.id)}" type="button">Remove</button>
              </td>
            </tr>
          `;
        })
        .join('');
    }

    // Show "Import Topics from Survey CSV" if survey has topics and presenters list can benefit
    const btnImport = $('btnImportSurveyTopics');
    if (state.surveyResponses.length > 0) {
      btnImport.classList.remove('hidden');
    } else {
      btnImport.classList.add('hidden');
    }

    updateMatchingAndUI();
  }

  function handlePresenterSubmit(e) {
    e.preventDefault();
    const topic = $('inputTopic').value.trim();
    const presenter = $('inputPresenter').value.trim();
    const room = $('inputRoom').value.trim();
    const capRaw = $('inputCap').value.trim();
    const maxCapacity = capRaw ? Math.max(1, parseInt(capRaw, 10)) : null;

    if (!topic || !presenter) return;

    if (state.editingPresenterId) {
      const target = state.presenters.find((p) => p.id === state.editingPresenterId);
      if (target) {
        target.topic = topic;
        target.presenter = presenter;
        target.room = room;
        target.maxCapacity = maxCapacity;
      }
      state.editingPresenterId = null;
      $('btnAddPresenter').textContent = 'Add Presenter';
    } else {
      state.presenters.push({
        id: `room_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        topic,
        presenter,
        room,
        maxCapacity
      });
    }

    $('presenterForm').reset();
    renderPresenters();
  }

  function handleImportSurveyTopics() {
    if (state.surveyResponses.length === 0) return;
    const surveyTopics = CS.extractSurveyTopics(state.surveyResponses);
    const existingNorm = new Set(state.presenters.map((p) => CS.normalizeText(p.topic)));
    let added = 0;
    surveyTopics.forEach((t, idx) => {
      if (!existingNorm.has(CS.normalizeText(t.label))) {
        state.presenters.push({
          id: `room_imp_${Date.now()}_${idx}`,
          topic: t.label,
          presenter: 'TBD Presenter',
          room: '',
          maxCapacity: null
        });
        existingNorm.add(CS.normalizeText(t.label));
        added++;
      }
    });
    renderPresenters();
    showAlert(
      added > 0
        ? `Imported ${added} career topic(s) from the survey CSV. Fill in presenter names when ready.`
        : 'All survey topics are already in your presenter list.',
      'good'
    );
  }

  // ---------- Step 2: CSV Loading & Column Mapping ----------
  function populateSelect(selectEl, headers, selectedVal, allowNone = true) {
    const opts = [];
    if (allowNone) {
      opts.push('<option value="">— None / Not Used —</option>');
    }
    headers.forEach((h) => {
      const sel = h === selectedVal ? ' selected' : '';
      opts.push(`<option value="${escapeHtml(h)}"${sel}>${escapeHtml(h)}</option>`);
    });
    selectEl.innerHTML = opts.join('');
  }

  function loadMasterCsvText(text, filename = 'Pasted CSV') {
    const parsed = CS.parseCSV(text);
    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      showAlert('Could not find any student rows in the Master Student CSV.', 'error');
      return;
    }
    state.masterCsv = { ...parsed, filename };
    state.masterColMap = CS.detectStudentColumns(parsed.headers);
    state.manualLinks = {};
    state.schedule = null;

    $('masterFileStatus').textContent = `${filename} (${parsed.rows.length} rows)`;
    $('masterMappingBox').classList.remove('hidden');

    populateSelect($('mapMasterEmail'), parsed.headers, state.masterColMap.email);
    populateSelect($('mapMasterFullName'), parsed.headers, state.masterColMap.fullName);
    populateSelect($('mapMasterFirst'), parsed.headers, state.masterColMap.firstName);
    populateSelect($('mapMasterLast'), parsed.headers, state.masterColMap.lastName);
    populateSelect($('mapMasterGrade'), parsed.headers, state.masterColMap.grade);
    populateSelect($('mapMasterHomeroom'), parsed.headers, state.masterColMap.homeroom);

    rebuildMasterStudents();
    showAlert(`Loaded ${state.students.length} students from Master Roster.`, 'good');
  }

  function rebuildMasterStudents() {
    if (!state.masterCsv) return;
    state.masterColMap = {
      email: $('mapMasterEmail').value,
      fullName: $('mapMasterFullName').value,
      firstName: $('mapMasterFirst').value,
      lastName: $('mapMasterLast').value,
      grade: $('mapMasterGrade').value,
      homeroom: $('mapMasterHomeroom').value,
      studentId: state.masterColMap ? state.masterColMap.studentId : ''
    };
    state.students = CS.buildMasterStudents(state.masterCsv, state.masterColMap);
    $('masterCountBadge').textContent = `${state.students.length} students`;
    updateMatchingAndUI();
  }

  function loadSurveyCsvText(text, filename = 'Pasted CSV') {
    const parsed = CS.parseCSV(text);
    if (parsed.headers.length === 0 || parsed.rows.length === 0) {
      showAlert('Could not find any response rows in the Google Form CSV.', 'error');
      return;
    }
    state.surveyCsv = { ...parsed, filename };
    state.surveyColMap = CS.detectSurveyColumns(parsed.headers);
    state.manualLinks = {};
    state.ignoredResponses = {};
    state.topicMap = {};
    state.schedule = null;

    $('surveyFileStatus').textContent = `${filename} (${parsed.rows.length} rows)`;
    $('surveyMappingBox').classList.remove('hidden');

    populateSelect($('mapSurveyEmail'), parsed.headers, state.surveyColMap.email);
    populateSelect($('mapSurveyName'), parsed.headers, state.surveyColMap.name);
    $('mapSurveyMode').value = state.surveyColMap.mode;

    populateSelect($('mapRank1'), parsed.headers, state.surveyColMap.rankColumns[0] || '');
    populateSelect($('mapRank2'), parsed.headers, state.surveyColMap.rankColumns[1] || '');
    populateSelect($('mapRank3'), parsed.headers, state.surveyColMap.rankColumns[2] || '');
    populateSelect($('mapRank4'), parsed.headers, state.surveyColMap.rankColumns[3] || '');

    rebuildSurveyResponses();
    renderPresenters();
    showAlert(`Loaded ${state.surveyResponses.length} unique survey responses.`, 'good');
  }

  function rebuildSurveyResponses() {
    if (!state.surveyCsv) return;
    const mode = $('mapSurveyMode').value;
    const email = $('mapSurveyEmail').value;
    const name = $('mapSurveyName').value;

    $('rankColsGroup').classList.toggle('hidden', mode !== 'rank_columns');
    $('careerColsNote').classList.toggle('hidden', mode !== 'career_columns');

    let careerColumns = [];
    if (mode === 'career_columns') {
      const used = new Set([email, name, state.surveyColMap.timestamp].filter(Boolean));
      careerColumns = state.surveyCsv.headers.filter(
        (h) => !used.has(h) && /\[.+\]\s*$/.test(h)
      );
      if (careerColumns.length === 0) {
        careerColumns = state.surveyCsv.headers.filter((h) => !used.has(h));
      }
      $('careerColsCount').textContent = String(careerColumns.length);
    }

    state.surveyColMap = {
      ...state.surveyColMap,
      mode,
      email,
      name,
      rankColumns: [
        $('mapRank1').value,
        $('mapRank2').value,
        $('mapRank3').value,
        $('mapRank4').value
      ],
      careerColumns
    };

    state.surveyResponses = CS.parseSurveyResponses(state.surveyCsv, state.surveyColMap);
    $('surveyCountBadge').textContent = `${state.surveyResponses.length} responses`;
    updateMatchingAndUI();
  }

  function updateMatchingAndUI() {
    const card = $('matchingSummaryCard');
    if (state.students.length === 0) {
      card.classList.add('hidden');
      return;
    }

    card.classList.remove('hidden');
    const activeResponses = state.surveyResponses.filter(
      (r) => !state.ignoredResponses[r.responseId]
    );
    const match = CS.matchStudentsAndSurvey(
      state.students,
      activeResponses,
      state.manualLinks
    );
    state.matchResult = match;

    $('matchTotalStudents').textContent = String(state.students.length);
    $('matchFoundCount').textContent = String(match.matchedByStudentId.size);
    $('matchMissingCount').textContent = String(match.missingStudents.length);
    $('matchUnmatchedCount').textContent = String(match.unmatchedResponses.length);
    $('matchDupCount').textContent = String(match.duplicateCount);

    const unmatchedPill = $('unmatchedPill');
    unmatchedPill.classList.toggle('kpi-danger', match.unmatchedResponses.length > 0);

    // Render unmatched survey responses
    const unmatchedSec = $('unmatchedSection');
    if (match.unmatchedResponses.length === 0) {
      unmatchedSec.classList.add('hidden');
    } else {
      unmatchedSec.classList.remove('hidden');
      const unsubmittedOptions = match.missingStudents
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(
          (st) =>
            `<option value="${escapeHtml(st.id)}">${escapeHtml(st.name)} (${escapeHtml(st.email || 'no email')})</option>`
        )
        .join('');

      $('unmatchedTbody').innerHTML = match.unmatchedResponses
        .map((resp) => {
          const topSug = resp.suggestions && resp.suggestions[0];
          const sugBtn = topSug
            ? `<button class="btn btn-small btn-primary" data-quick-link="${escapeHtml(resp.responseId)}" data-student-id="${escapeHtml(topSug.studentId)}" type="button">
                 Link &rarr; ${escapeHtml(topSug.name)}
               </button>`
            : '';

          return `
            <tr>
              <td><code>${escapeHtml(resp.email || '(blank)')}</code></td>
              <td>${escapeHtml(resp.name || '—')}</td>
              <td><span class="muted">${escapeHtml(resp.choices.join(' › ') || '—')}</span></td>
              <td>
                <div class="inline-group">
                  ${sugBtn}
                  <select class="link-student-select" data-resp-id="${escapeHtml(resp.responseId)}">
                    <option value="">Select student to link...</option>
                    ${unsubmittedOptions}
                  </select>
                  <button class="btn btn-small btn-ghost" data-ignore-resp="${escapeHtml(resp.responseId)}" type="button">Ignore</button>
                </div>
              </td>
            </tr>
          `;
        })
        .join('');
    }

    // Topic Check
    const topicSec = $('topicMapSection');
    if (state.surveyResponses.length > 0 && state.presenters.length > 0) {
      const surveyTopics = CS.extractSurveyTopics(activeResponses);
      const unresolved = surveyTopics.filter(
        (t) => !CS.resolveChoiceToTopic(t.label, state.presenters, state.topicMap)
      );
      const uniquePresenterTopics = [
        ...new Set(state.presenters.map((p) => p.topic.trim()).filter(Boolean))
      ];

      if (unresolved.length > 0 || Object.keys(state.topicMap).length > 0) {
        topicSec.classList.remove('hidden');
        const rowsToShow = surveyTopics.filter(
          (t) =>
            state.topicMap[t.label] ||
            !CS.resolveChoiceToTopic(t.label, state.presenters, {})
        );
        $('topicMapTbody').innerHTML = rowsToShow
          .map((t) => {
            const current =
              state.topicMap[t.label] ||
              CS.resolveChoiceToTopic(t.label, state.presenters, state.topicMap);
            const opts = uniquePresenterTopics
              .map(
                (pt) =>
                  `<option value="${escapeHtml(pt)}"${pt === current ? ' selected' : ''}>${escapeHtml(pt)}</option>`
              )
              .join('');
            return `
              <tr>
                <td><strong>${escapeHtml(t.label)}</strong></td>
                <td>${t.totalMentions} (${t.rank1Count} #1s)</td>
                <td>
                  <div class="inline-group">
                    <select class="topic-map-select" data-survey-choice="${escapeHtml(t.label)}">
                      <option value="">— Unmapped (will ignore) —</option>
                      ${opts}
                    </select>
                    <button class="btn btn-small btn-secondary" data-add-topic="${escapeHtml(t.label)}" type="button">+ Add Topic</button>
                  </div>
                </td>
              </tr>
            `;
          })
          .join('');
      } else {
        topicSec.classList.add('hidden');
      }
    } else {
      topicSec.classList.add('hidden');
    }

    // Missing students preview
    const missingDetails = $('missingStudentsDetails');
    if (match.missingStudents.length > 0) {
      missingDetails.classList.remove('hidden');
      $('missingStudentsSummaryCount').textContent = String(match.missingStudents.length);
      $('missingStudentsList').innerHTML = match.missingStudents
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .map(
          (st) =>
            `<span class="chip">${escapeHtml(st.name)}${st.grade ? ` (Gr ${escapeHtml(st.grade)})` : ''}</span>`
        )
        .join('');
    } else {
      missingDetails.classList.add('hidden');
    }
  }

  // ---------- Step 3: Schedule Generation & Interactive Editing ----------
  function runScheduler(switchToStep3 = true) {
    try {
      const activeResponses = state.surveyResponses.filter(
        (r) => !state.ignoredResponses[r.responseId]
      );
      const match = CS.matchStudentsAndSurvey(
        state.students,
        activeResponses,
        state.manualLinks
      );
      state.matchResult = match;

      state.sessions = parseInt($('selectSessions').value, 10) || 1;
      state.tolerance = parseInt($('selectTolerance').value, 10) || 0;
      state.seed = parseInt($('inputSeed').value, 10) || 42;

      state.schedule = CS.generateSchedule({
        presenters: state.presenters,
        students: state.students,
        matchedByStudentId: match.matchedByStudentId,
        topicMap: state.topicMap,
        options: {
          sessions: state.sessions,
          tolerance: state.tolerance,
          seed: state.seed
        }
      });

      state.activeSessionTab = 1;
      renderSchedule();
      if (switchToStep3) {
        goToStep(3);
      }
      showAlert('Balanced schedule generated!', 'good');
    } catch (err) {
      showAlert(err.message || 'Could not generate schedule.', 'error');
    }
  }

  function badgeClassForAssignment(a, hasSurvey) {
    if (!hasSurvey) return 'badge-warn';
    if (a.choiceRank === 1) return 'badge-good';
    if (a.choiceRank === 2) return 'badge-primary';
    if (a.choiceRank === 3 || a.choiceRank === 4) return 'badge';
    return 'badge-danger';
  }

  function renderSchedule() {
    if (!state.schedule) return;
    const sched = state.schedule;
    const st = sched.stats;

    $('scheduleStatsRow').innerHTML = `
      <div class="kpi-pill kpi-good">
        <span class="kpi-val">${st.pctRank1}%</span>
        <span class="kpi-lbl">Got #1 Choice (${st.rankCounts[1]})</span>
      </div>
      <div class="kpi-pill kpi-good">
        <span class="kpi-val">${st.pctTop2}%</span>
        <span class="kpi-lbl">Got Top 2 (${st.rankCounts[1] + st.rankCounts[2]})</span>
      </div>
      <div class="kpi-pill">
        <span class="kpi-val">${st.pctTop4}%</span>
        <span class="kpi-lbl">Got Top 4 (${st.rankCounts[1] + st.rankCounts[2] + st.rankCounts[3] + st.rankCounts[4]})</span>
      </div>
      <div class="kpi-pill kpi-warn">
        <span class="kpi-val">${st.nonSurveyStudents}</span>
        <span class="kpi-lbl">No Survey (Placed in Space)</span>
      </div>
      <div class="kpi-pill">
        <span class="kpi-val">${st.minRoomSize} – ${st.maxRoomSize}</span>
        <span class="kpi-lbl">Room Size Range (Avg ${st.targetAvg})</span>
      </div>
    `;

    // Session tabs
    const sessTabs = $('sessionTabs');
    if (sched.sessions > 1) {
      sessTabs.classList.remove('hidden');
      sessTabs.innerHTML = Array.from({ length: sched.sessions }, (_, i) => {
        const sNum = i + 1;
        const active = state.activeSessionTab === sNum ? 'active' : '';
        return `<button class="tab-pill ${active}" data-session-tab="${sNum}" type="button">Session ${sNum}</button>`;
      }).join('');
    } else {
      sessTabs.classList.add('hidden');
    }

    const query = CS.normalizeText(state.searchQuery);

    if (state.resultsView === 'rooms') {
      $('roomCardsContainer').classList.remove('hidden');
      $('allStudentsContainer').classList.add('hidden');

      const sIdx = state.activeSessionTab - 1;
      const maxCapDisplay = Math.max(...sched.baseCaps, 1);

      $('roomCardsContainer').innerHTML = sched.presenters
        .map((room, rIdx) => {
          const members = sched.studentRecords
            .filter((rec) => {
              const a = rec.assignments[sIdx];
              return a && a.roomId === room.id;
            })
            .sort((a, b) => a.name.localeCompare(b.name));

          const filteredMembers = query
            ? members.filter(
                (m) =>
                  CS.normalizeText(m.name).includes(query) ||
                  CS.normalizeText(m.email).includes(query) ||
                  CS.normalizeText(room.topic).includes(query) ||
                  CS.normalizeText(room.presenter).includes(query)
              )
            : members;

          if (query && filteredMembers.length === 0 && !CS.normalizeText(room.topic).includes(query)) {
            return '';
          }

          const rankTallies = { 1: 0, 2: 0, 3: 0, 4: 0, other: 0, noSurvey: 0 };
          members.forEach((m) => {
            const a = m.assignments[sIdx];
            if (!m.hasSurvey) rankTallies.noSurvey++;
            else if (a.choiceRank >= 1 && a.choiceRank <= 4) rankTallies[a.choiceRank]++;
            else rankTallies.other++;
          });

          const target = sched.baseCaps[rIdx];
          const pct = Math.min(100, Math.round((members.length / Math.max(target, maxCapDisplay)) * 100));

          const moveOptions = sched.presenters
            .map(
              (dest) =>
                `<option value="${escapeHtml(dest.id)}"${dest.id === room.id ? ' selected' : ''}>${escapeHtml(dest.topic)}</option>`
            )
            .join('');

          const rosterHtml = filteredMembers
            .map((m) => {
              const a = m.assignments[sIdx];
              const badgeCls = badgeClassForAssignment(a, m.hasSurvey);
              return `
                <li class="room-roster-item">
                  <div class="stu-info">
                    <span class="stu-name">${escapeHtml(m.name)}</span>
                    <span class="stu-sub">${escapeHtml(m.email || '')}${m.grade ? ` · Gr ${escapeHtml(m.grade)}` : ''}</span>
                  </div>
                  <div class="stu-actions">
                    <span class="badge ${badgeCls}">${escapeHtml(a.choiceGot)}</span>
                    <select class="move-select" title="Move student to another room" data-move-stu="${escapeHtml(m.id)}" data-move-sess="${sIdx}">
                      ${moveOptions}
                    </select>
                  </div>
                </li>
              `;
            })
            .join('');

          return `
            <div class="room-card">
              <div class="room-card-head">
                <div class="room-card-title-row">
                  <div>
                    <h3 class="room-card-title">${escapeHtml(room.topic)}</h3>
                    <div class="room-card-meta">${escapeHtml(room.presenter)}${room.room ? ` · ${escapeHtml(room.room)}` : ''}</div>
                  </div>
                  <span class="badge badge-primary">${members.length} / ${target} target</span>
                </div>
                <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
                <div class="room-mini-badges">
                  ${rankTallies[1] ? `<span class="badge badge-good">#1: ${rankTallies[1]}</span>` : ''}
                  ${rankTallies[2] ? `<span class="badge badge-primary">#2: ${rankTallies[2]}</span>` : ''}
                  ${rankTallies[3] ? `<span class="badge">#3: ${rankTallies[3]}</span>` : ''}
                  ${rankTallies[4] ? `<span class="badge">#4: ${rankTallies[4]}</span>` : ''}
                  ${rankTallies.other ? `<span class="badge badge-danger">Space: ${rankTallies.other}</span>` : ''}
                  ${rankTallies.noSurvey ? `<span class="badge badge-warn">No Survey: ${rankTallies.noSurvey}</span>` : ''}
                </div>
              </div>
              <ul class="room-roster-list">
                ${rosterHtml || '<li class="room-roster-item"><span class="muted">No matching students</span></li>'}
              </ul>
            </div>
          `;
        })
        .join('');
    } else {
      $('roomCardsContainer').classList.add('hidden');
      $('allStudentsContainer').classList.remove('hidden');

      const sorted = sched.studentRecords
        .slice()
        .sort((a, b) => a.name.localeCompare(b.name))
        .filter((rec) => {
          if (!query) return true;
          const roomText = rec.assignments.map((a) => `${a.topic} ${a.presenter}`).join(' ');
          return (
            CS.normalizeText(rec.name).includes(query) ||
            CS.normalizeText(rec.email).includes(query) ||
            CS.normalizeText(roomText).includes(query)
          );
        });

      $('allStudentsTbody').innerHTML = sorted
        .map((rec) => {
          const surveyBadge = rec.hasSurvey
            ? `<span class="badge badge-good">Submitted</span>`
            : `<span class="badge badge-warn">No Survey</span>`;

          const roomsDesc = rec.assignments
            .map((a) => {
              const prefix = sched.sessions > 1 ? `S${a.session}: ` : '';
              return `${prefix}<strong>${escapeHtml(a.topic)}</strong> (${escapeHtml(a.presenter)}${a.roomName ? `, ${escapeHtml(a.roomName)}` : ''})`;
            })
            .join('<br/>');

          const gotBadges = rec.assignments
            .map((a) => {
              const cls = badgeClassForAssignment(a, rec.hasSurvey);
              return `<span class="badge ${cls}">${escapeHtml(a.choiceGot)}</span>`;
            })
            .join(' ');

          return `
            <tr>
              <td><strong>${escapeHtml(rec.name)}</strong></td>
              <td>${escapeHtml(rec.email || '—')}</td>
              <td>${escapeHtml(rec.grade || '—')}</td>
              <td>${surveyBadge}</td>
              <td>${roomsDesc}</td>
              <td>${gotBadges}</td>
            </tr>
          `;
        })
        .join('');
    }
  }

  function handleMoveStudent(studentId, sessionIdx, newRoomId) {
    if (!state.schedule) return;
    const rec = state.schedule.studentRecords.find((r) => r.id === studentId);
    if (!rec || !rec.assignments[sessionIdx]) return;

    // Warn if student already has that topic in another session
    const destRoom = state.schedule.presenters.find((p) => p.id === newRoomId);
    if (!destRoom) return;

    if (state.schedule.sessions > 1) {
      const duplicateInOther = rec.assignments.some(
        (a, idx) => idx !== sessionIdx && CS.normalizeText(a.topic) === CS.normalizeText(destRoom.topic)
      );
      if (duplicateInOther) {
        showAlert(
          `Note: ${rec.name} is already assigned to "${destRoom.topic}" in another rotation.`,
          'info'
        );
      }
    }

    rec.assignments[sessionIdx].roomId = destRoom.id;
    CS.recalculateScheduleStats(state.schedule);
    renderSchedule();
  }

  // ---------- Step 4: Exports & Printing ----------
  function exportMasterCSV() {
    if (!state.schedule) {
      showAlert('Please generate the schedule first.', 'error');
      return;
    }
    const sched = state.schedule;
    const headers = ['Student Name', 'Email', 'Grade', 'Homeroom', 'Survey Submitted'];
    for (let s = 1; s <= sched.sessions; s++) {
      const p = sched.sessions > 1 ? `Session ${s} ` : '';
      headers.push(`${p}Career Topic`, `${p}Presenter`, `${p}Room`, `${p}Choice Received`);
    }

    const rows = sched.studentRecords
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((rec) => {
        const base = [
          rec.name,
          rec.email,
          rec.grade,
          rec.homeroom,
          rec.hasSurvey ? 'Yes' : 'No'
        ];
        rec.assignments.forEach((a) => {
          base.push(a.topic, a.presenter, a.roomName || '', a.choiceGot);
        });
        return base;
      });

    downloadFile('career-fair-master-schedule.csv', CS.toCSV(headers, rows));
  }

  function exportRostersCSV() {
    if (!state.schedule) {
      showAlert('Please generate the schedule first.', 'error');
      return;
    }
    const sched = state.schedule;
    const headers = [
      'Session',
      'Career Topic',
      'Presenter',
      'Room',
      'Student Name',
      'Email',
      'Grade',
      'Homeroom',
      'Choice Received'
    ];
    const rows = [];

    for (let sIdx = 0; sIdx < sched.sessions; sIdx++) {
      sched.presenters.forEach((room) => {
        const members = sched.studentRecords
          .filter((rec) => rec.assignments[sIdx] && rec.assignments[sIdx].roomId === room.id)
          .sort((a, b) => a.name.localeCompare(b.name));
        members.forEach((m) => {
          const a = m.assignments[sIdx];
          rows.push([
            sched.sessions > 1 ? `Session ${sIdx + 1}` : 'Session 1',
            room.topic,
            room.presenter,
            room.room || '',
            m.name,
            m.email,
            m.grade,
            m.homeroom,
            a.choiceGot
          ]);
        });
      });
    }

    downloadFile('career-fair-room-rosters.csv', CS.toCSV(headers, rows));
  }

  function printRoomSheets() {
    if (!state.schedule) {
      showAlert('Please generate the schedule first.', 'error');
      return;
    }
    const sched = state.schedule;
    const pages = [];

    for (let sIdx = 0; sIdx < sched.sessions; sIdx++) {
      sched.presenters.forEach((room) => {
        const members = sched.studentRecords
          .filter((rec) => rec.assignments[sIdx] && rec.assignments[sIdx].roomId === room.id)
          .sort((a, b) => a.name.localeCompare(b.name));

        const sessionLabel = sched.sessions > 1 ? ` — Session ${sIdx + 1}` : '';
        const rowsHtml = members
          .map(
            (m, i) => `
              <tr>
                <td style="width:32px">${i + 1}</td>
                <td>${escapeHtml(m.name)}</td>
                <td>${escapeHtml(m.grade || '')}</td>
                <td>${escapeHtml(m.homeroom || '')}</td>
                <td style="width:90px"></td>
              </tr>
            `
          )
          .join('');

        pages.push(`
          <div class="print-page">
            <div class="print-header">
              <h1>${escapeHtml(room.topic)}${escapeHtml(sessionLabel)}</h1>
              <p><strong>Presenter:</strong> ${escapeHtml(room.presenter)} &nbsp;|&nbsp; <strong>Room:</strong> ${escapeHtml(room.room || 'TBD')} &nbsp;|&nbsp; <strong>Students:</strong> ${members.length}</p>
            </div>
            <table class="print-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Student Name</th>
                  <th>Grade</th>
                  <th>Homeroom</th>
                  <th>Check-In</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        `);
      });
    }

    $('printArea').innerHTML = pages.join('');
    window.print();
  }

  function printMasterLookup() {
    if (!state.schedule) {
      showAlert('Please generate the schedule first.', 'error');
      return;
    }
    const sched = state.schedule;
    const sorted = sched.studentRecords.slice().sort((a, b) => a.name.localeCompare(b.name));

    const sessionHeaders = Array.from({ length: sched.sessions }, (_, i) =>
      sched.sessions > 1 ? `<th>Session ${i + 1}</th>` : '<th>Assigned Career Room</th>'
    ).join('');

    const rowsHtml = sorted
      .map((rec) => {
        const cells = rec.assignments
          .map(
            (a) =>
              `<td><strong>${escapeHtml(a.topic)}</strong><br/><small>${escapeHtml(a.presenter)}${a.roomName ? ` · ${escapeHtml(a.roomName)}` : ''}</small></td>`
          )
          .join('');
        return `
          <tr>
            <td>${escapeHtml(rec.name)}</td>
            <td>${escapeHtml(rec.grade || '')}</td>
            <td>${escapeHtml(rec.homeroom || '')}</td>
            ${cells}
          </tr>
        `;
      })
      .join('');

    $('printArea').innerHTML = `
      <div class="print-page">
        <div class="print-header">
          <h1>Jr High Career Fair — Master Student Directory</h1>
          <p>Total Students: ${sorted.length} &nbsp;|&nbsp; Sessions: ${sched.sessions}</p>
        </div>
        <table class="print-table">
          <thead>
            <tr>
              <th>Student Name</th>
              <th>Grade</th>
              <th>Homeroom</th>
              ${sessionHeaders}
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
    `;
    window.print();
  }

  // ---------- Sample Data & Sample CSV Generators ----------
  function buildDemoData() {
    const presenters = [
      { id: 'demo_1', topic: 'Nursing & Healthcare', presenter: 'Dr. Maya Patel', room: 'Room 101', maxCapacity: null },
      { id: 'demo_2', topic: 'Software & Game Design', presenter: 'Marcus Chen', room: 'Computer Lab', maxCapacity: null },
      { id: 'demo_3', topic: 'Trades & Welding', presenter: 'Carlos Gomez', room: 'Shop Bay B', maxCapacity: null },
      { id: 'demo_4', topic: 'Veterinary Science', presenter: 'Dr. Hannah Brooks', room: 'Room 108', maxCapacity: null },
      { id: 'demo_5', topic: 'Law & Forensics', presenter: 'Det. Jordan Reed', room: 'Library', maxCapacity: null },
      { id: 'demo_6', topic: 'Culinary Arts', presenter: 'Chef Elena Rossi', room: 'FACS Kitchen', maxCapacity: null }
    ];

    const firstNames = [
      'Aiden', 'Bella', 'Caleb', 'Daisy', 'Ethan', 'Fiona', 'Gavin', 'Hazel', 'Isaac', 'Jada',
      'Kaden', 'Lily', 'Mason', 'Nora', 'Owen', 'Piper', 'Quinn', 'Riley', 'Sofia', 'Tyler',
      'Uma', 'Victor', 'Willow', 'Xavier', 'Yara', 'Zach', 'Amelia', 'Bryce', 'Chloe', 'Dylan',
      'Elena', 'Finn', 'Grace', 'Henry', 'Iris', 'Jack', 'Kira', 'Liam', 'Maya', 'Noah',
      'Olive', 'Parker', 'Ruby', 'Sam', 'Tessa', 'Uri', 'Vera', 'Wyatt', 'Zoe', 'Lucas',
      'Mila', 'Leo', 'Aria', 'Eli', 'Nadia', 'Cole', 'Sadie', 'Max', 'Clara', 'Julian'
    ];
    const lastNames = [
      'Adams', 'Baker', 'Carter', 'Diaz', 'Evans', 'Foster', 'Garcia', 'Hayes', 'Irwin', 'Jones',
      'Kim', 'Lopez', 'Miller', 'Nguyen', 'Ortiz', 'Perez', 'Quinn', 'Rivera', 'Scott', 'Taylor'
    ];

    const masterRows = [];
    const surveyRows = [];
    const topics = presenters.map((p) => p.topic);

    for (let i = 0; i < 60; i++) {
      const fn = firstNames[i];
      const ln = lastNames[i % lastNames.length];
      const email = `${fn.toLowerCase()}.${ln.toLowerCase()}@jrhigh.edu`;
      const grade = i % 2 === 0 ? '7' : '8';
      const homeroom = `Rm ${201 + (i % 6)}`;
      masterRows.push([fn, ln, email, grade, homeroom]);

      // 48 students fill out the survey; last 12 do NOT fill it out
      if (i < 48) {
        // Skew popularity toward Software & Veterinary to demonstrate balancing!
        let c1;
        if (i < 22) c1 = topics[1]; // Software & Game Design (very popular!)
        else if (i < 34) c1 = topics[3]; // Veterinary Science
        else c1 = topics[i % topics.length];

        const rest = topics.filter((t) => t !== c1);
        const c2 = rest[i % rest.length];
        const c3 = rest[(i + 1) % rest.length];
        const c4 = rest[(i + 2) % rest.length];

        // Introduce 1 realistic typo email on row 15 so user sees unmatched email linking
        const respEmail = i === 15 ? `${fn.toLowerCase()}.${ln.toLowerCase()}@gmail.com` : email;
        const ts = `11/18/2026 09:${String(10 + (i % 45)).padStart(2, '0')}:00`;
        surveyRows.push([ts, respEmail, `${fn} ${ln}`, c1, c2, c3, c4]);
      }
    }

    const masterCsvText = CS.toCSV(
      ['First Name', 'Last Name', 'Email', 'Grade', 'Homeroom'],
      masterRows
    );
    const surveyCsvText = CS.toCSV(
      ['Timestamp', 'Email Address', 'Full Name', '1st Choice', '2nd Choice', '3rd Choice', '4th Choice'],
      surveyRows
    );

    return { presenters, masterCsvText, surveyCsvText };
  }

  function loadSampleData() {
    const demo = buildDemoData();
    state.presenters = demo.presenters;
    state.editingPresenterId = null;
    $('btnAddPresenter').textContent = 'Add Presenter';

    loadMasterCsvText(demo.masterCsvText, 'sample-master-students.csv');
    loadSurveyCsvText(demo.surveyCsvText, 'sample-google-form-responses.csv');
    renderPresenters();
    showAlert(
      'Sample data loaded: 6 presenters, 60 students, 48 survey responses (12 non-respondents + 1 personal email example). Review Step 2 or click Generate!',
      'info'
    );
  }

  // ---------- Wire Events ----------
  function bindEvents() {
    document.querySelectorAll('.step-tab').forEach((btn) => {
      btn.addEventListener('click', () => goToStep(Number(btn.dataset.step)));
    });
    document.querySelectorAll('.btn-next').forEach((btn) => {
      btn.addEventListener('click', () => goToStep(Number(btn.dataset.goto)));
    });

    $('presenterForm').addEventListener('submit', handlePresenterSubmit);
    $('presentersTbody').addEventListener('click', (e) => {
      const editId = e.target.getAttribute('data-edit-presenter');
      const delId = e.target.getAttribute('data-del-presenter');
      if (editId) {
        const p = state.presenters.find((x) => x.id === editId);
        if (p) {
          state.editingPresenterId = p.id;
          $('inputTopic').value = p.topic;
          $('inputPresenter').value = p.presenter;
          $('inputRoom').value = p.room || '';
          $('inputCap').value = p.maxCapacity || '';
          $('btnAddPresenter').textContent = 'Save Changes';
          $('inputTopic').focus();
        }
      } else if (delId) {
        state.presenters = state.presenters.filter((x) => x.id !== delId);
        renderPresenters();
      }
    });

    $('btnImportSurveyTopics').addEventListener('click', handleImportSurveyTopics);
    $('btnRandomSeed').addEventListener('click', () => {
      $('inputSeed').value = String(Math.floor(1 + Math.random() * 99999));
    });

    // File Dropzones & Inputs
    const setupDropzone = (dropzoneId, inputId, handler) => {
      const dz = $(dropzoneId);
      const inp = $(inputId);
      inp.addEventListener('change', (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => handler(String(reader.result || ''), file.name);
        reader.readAsText(file);
        inp.value = '';
      });
      dz.addEventListener('dragover', (e) => {
        e.preventDefault();
        dz.classList.add('dragover');
      });
      dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
      dz.addEventListener('drop', (e) => {
        e.preventDefault();
        dz.classList.remove('dragover');
        const file = e.dataTransfer.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => handler(String(reader.result || ''), file.name);
        reader.readAsText(file);
      });
    };

    setupDropzone('masterDropzone', 'masterFileInput', loadMasterCsvText);
    setupDropzone('surveyDropzone', 'surveyFileInput', loadSurveyCsvText);

    $('btnParseMasterPaste').addEventListener('click', () => {
      loadMasterCsvText($('masterPaste').value, 'Pasted Master Roster');
    });
    $('btnParseSurveyPaste').addEventListener('click', () => {
      loadSurveyCsvText($('surveyPaste').value, 'Pasted Google Form CSV');
    });

    // Column mapping changes
    ['mapMasterEmail', 'mapMasterFullName', 'mapMasterFirst', 'mapMasterLast', 'mapMasterGrade', 'mapMasterHomeroom']
      .forEach((id) => $(id).addEventListener('change', rebuildMasterStudents));

    ['mapSurveyEmail', 'mapSurveyName', 'mapSurveyMode', 'mapRank1', 'mapRank2', 'mapRank3', 'mapRank4']
      .forEach((id) => $(id).addEventListener('change', rebuildSurveyResponses));

    // Unmatched response actions
    $('unmatchedTbody').addEventListener('click', (e) => {
      const respId = e.target.getAttribute('data-quick-link');
      const stuId = e.target.getAttribute('data-student-id');
      if (respId && stuId) {
        state.manualLinks[respId] = stuId;
        updateMatchingAndUI();
        return;
      }
      const ignoreId = e.target.getAttribute('data-ignore-resp');
      if (ignoreId) {
        state.ignoredResponses[ignoreId] = true;
        updateMatchingAndUI();
      }
    });

    $('unmatchedTbody').addEventListener('change', (e) => {
      if (e.target.classList.contains('link-student-select')) {
        const respId = e.target.getAttribute('data-resp-id');
        const stuId = e.target.value;
        if (respId && stuId) {
          state.manualLinks[respId] = stuId;
          updateMatchingAndUI();
        }
      }
    });

    // Topic mapping actions
    $('topicMapTbody').addEventListener('change', (e) => {
      if (e.target.classList.contains('topic-map-select')) {
        const choice = e.target.getAttribute('data-survey-choice');
        const targetTopic = e.target.value;
        if (targetTopic) {
          state.topicMap[choice] = targetTopic;
        } else {
          delete state.topicMap[choice];
        }
        updateMatchingAndUI();
      }
    });

    $('topicMapTbody').addEventListener('click', (e) => {
      const newTopic = e.target.getAttribute('data-add-topic');
      if (newTopic) {
        state.presenters.push({
          id: `room_add_${Date.now()}`,
          topic: newTopic,
          presenter: 'TBD Presenter',
          room: '',
          maxCapacity: null
        });
        renderPresenters();
      }
    });

    // Generate buttons
    $('btnGoToGenerate').addEventListener('click', () => runScheduler(true));
    $('btnRegenerate').addEventListener('click', () => runScheduler(false));
    $('btnReshuffle').addEventListener('click', () => {
      $('inputSeed').value = String(Math.floor(1 + Math.random() * 99999));
      runScheduler(false);
    });

    // Results view & search
    $('sessionTabs').addEventListener('click', (e) => {
      const s = e.target.getAttribute('data-session-tab');
      if (s) {
        state.activeSessionTab = Number(s);
        renderSchedule();
      }
    });

    $('viewByRoomBtn').addEventListener('click', () => {
      state.resultsView = 'rooms';
      $('viewByRoomBtn').classList.add('active');
      $('viewByStudentBtn').classList.remove('active');
      renderSchedule();
    });

    $('viewByStudentBtn').addEventListener('click', () => {
      state.resultsView = 'students';
      $('viewByStudentBtn').classList.add('active');
      $('viewByRoomBtn').classList.remove('active');
      renderSchedule();
    });

    $('scheduleSearch').addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderSchedule();
    });

    $('roomCardsContainer').addEventListener('change', (e) => {
      if (e.target.classList.contains('move-select')) {
        const stuId = e.target.getAttribute('data-move-stu');
        const sessIdx = Number(e.target.getAttribute('data-move-sess'));
        const newRoomId = e.target.value;
        handleMoveStudent(stuId, sessIdx, newRoomId);
      }
    });

    // Export & Print
    $('btnExportMaster').addEventListener('click', exportMasterCSV);
    $('btnExportRosters').addEventListener('click', exportRostersCSV);
    $('btnPrintRooms').addEventListener('click', printRoomSheets);
    $('btnPrintMaster').addEventListener('click', printMasterLookup);

    // Sample CSV downloads & Demo
    $('btnDownloadSampleRoster').addEventListener('click', () => {
      downloadFile('sample-master-students.csv', buildDemoData().masterCsvText);
    });
    $('btnDownloadSampleSurvey').addEventListener('click', () => {
      downloadFile('sample-google-form-responses.csv', buildDemoData().surveyCsvText);
    });
    $('btnLoadDemo').addEventListener('click', loadSampleData);

    $('btnResetAll').addEventListener('click', () => {
      state.presenters = [];
      state.masterCsv = null;
      state.students = [];
      state.surveyCsv = null;
      state.surveyResponses = [];
      state.manualLinks = {};
      state.ignoredResponses = {};
      state.topicMap = {};
      state.schedule = null;
      $('masterFileStatus').textContent = 'No file loaded yet';
      $('surveyFileStatus').textContent = 'No file loaded yet';
      $('masterMappingBox').classList.add('hidden');
      $('surveyMappingBox').classList.add('hidden');
      $('matchingSummaryCard').classList.add('hidden');
      $('roomCardsContainer').innerHTML = '';
      $('allStudentsTbody').innerHTML = '';
      $('scheduleStatsRow').innerHTML = '';
      renderPresenters();
      goToStep(1);
    });

    // Modal
    const closeGuide = () => $('guideModal').classList.add('hidden');
    $('btnGoogleGuide').addEventListener('click', () => $('guideModal').classList.remove('hidden'));
    $('btnCloseGuide').addEventListener('click', closeGuide);
    $('btnCloseGuideFooter').addEventListener('click', closeGuide);
    $('guideModalBackdrop').addEventListener('click', closeGuide);
  }

  bindEvents();
  renderPresenters();
})();
