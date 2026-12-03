/**
 * Career Fair Scheduler - Core Logic (CSV parsing, Google Forms detection,
 * email matching, and balanced min-cost assignment solver).
 * Works both in the browser (window.CareerScheduler) and Node.js (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.CareerScheduler = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * Parse RFC-4180 CSV text into { headers: string[], rows: string[][] }.
   * Strips UTF-8 BOM and handles quoted fields, escaped quotes (""), and CRLF/LF.
   */
  function parseCSV(text) {
    if (!text || typeof text !== 'string') {
      return { headers: [], rows: [] };
    }
    const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
    const records = [];
    let row = [];
    let field = '';
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r') {
        if (clean[i + 1] === '\n') i++;
        row.push(field);
        records.push(row);
        row = [];
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        records.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field);
      records.push(row);
    }

    // Filter out trailing completely blank rows
    const nonEmpty = records.filter((r) => r.some((cell) => cell.trim() !== ''));
    if (nonEmpty.length === 0) {
      return { headers: [], rows: [] };
    }

    const headers = nonEmpty[0].map((h) => h.trim());
    const rows = nonEmpty.slice(1).map((r) => {
      const padded = r.slice(0, headers.length);
      while (padded.length < headers.length) padded.push('');
      return padded.map((cell) => cell.trim());
    });

    return { headers, rows };
  }

  /**
   * Serialize headers and row objects/arrays to RFC-4180 CSV string.
   */
  function toCSV(headers, rows) {
    const escapeCell = (val) => {
      const str = val === null || val === undefined ? '' : String(val);
      if (/[",\r\n]/.test(str)) {
        return '"' + str.replace(/"/g, '""') + '"';
      }
      return str;
    };
    const lines = [headers.map(escapeCell).join(',')];
    for (const r of rows) {
      lines.push(r.map(escapeCell).join(','));
    }
    return lines.join('\r\n');
  }

  function normalizeEmail(email) {
    return (email || '').trim().toLowerCase();
  }

  function normalizeText(str) {
    return (str || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ');
  }

  /**
   * Compute Levenshtein edit distance for fuzzy suggestions.
   */
  function editDistance(a, b) {
    const s1 = normalizeText(a);
    const s2 = normalizeText(b);
    const m = s1.length;
    const n = s2.length;
    if (m === 0) return n;
    if (n === 0) return m;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = s1[i - 1] === s2[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + cost
        );
      }
    }
    return dp[m][n];
  }

  /**
   * Auto-detect Master Student Roster CSV columns.
   */
  function detectStudentColumns(headers) {
    const findHeader = (patterns) => {
      for (const pat of patterns) {
        const idx = headers.findIndex((h) => pat.test(h.trim()));
        if (idx !== -1) return headers[idx];
      }
      return '';
    };

    const email = findHeader([
      /^email(\s*address)?$/i,
      /student.*email/i,
      /school.*email/i,
      /email/i
    ]);

    const firstName = findHeader([
      /^first\s*name$/i,
      /^first$/i,
      /^fname$/i,
      /given\s*name/i
    ]);

    const lastName = findHeader([
      /^last\s*name$/i,
      /^last$/i,
      /^lname$/i,
      /surname|family\s*name/i
    ]);

    const fullName =
      firstName && lastName
        ? ''
        : findHeader([
            /^(student\s*)?(full\s*)?name$/i,
            /^student$/i,
            /name/i
          ]);

    const grade = findHeader([/^grade(\s*level)?$/i, /^gr$/i, /grade/i]);
    const homeroom = findHeader([
      /^homeroom$/i,
      /^advisory$/i,
      /^teacher$/i,
      /homeroom|advisory/i
    ]);
    const studentId = findHeader([
      /^(student\s*)?id(\s*number)?$/i,
      /^sis\s*id$/i
    ]);

    return {
      email,
      fullName,
      firstName,
      lastName,
      grade,
      homeroom,
      studentId
    };
  }

  /**
   * Parse rank number (1-4) from strings like "1", "1st", "1st Choice", "Rank 1".
   */
  function parseRankNumber(text) {
    if (!text) return null;
    const str = String(text).trim();
    const match = str.match(/\b([1-4])(?:st|nd|rd|th)?\b/i);
    if (match) return parseInt(match[1], 10);
    return null;
  }

  /**
   * Auto-detect Google Form Survey CSV columns.
   * Supports:
   * 1. "rank_columns": 4 columns representing Rank 1..Rank 4 (dropdowns or grid rows=[1st..4th])
   * 2. "career_columns": N columns like "Topic [Nursing]" where cell value is 1..4
   */
  function detectSurveyColumns(headers) {
    const findHeader = (patterns) => {
      for (const pat of patterns) {
        const idx = headers.findIndex((h) => pat.test(h.trim()));
        if (idx !== -1) return headers[idx];
      }
      return '';
    };

    const email = findHeader([
      /^email(\s*address)?$/i,
      /school.*email/i,
      /email/i
    ]);
    const timestamp = findHeader([/^timestamp$/i, /submitted|date|time/i]);
    const name = findHeader([
      /^(student\s*)?(full\s*)?name$/i,
      /your\s*name/i,
      /name/i
    ]);

    // Check for rank-based columns (e.g., "1st Choice", "Choice 1", "Rank [1st Choice]")
    const rankPatterns = [
      /(?:\[|\b)(?:1st|first|rank\s*1|choice\s*1|#?\s*1\b)/i,
      /(?:\[|\b)(?:2nd|second|rank\s*2|choice\s*2|#?\s*2\b)/i,
      /(?:\[|\b)(?:3rd|third|rank\s*3|choice\s*3|#?\s*3\b)/i,
      /(?:\[|\b)(?:4th|fourth|rank\s*4|choice\s*4|#?\s*4\b)/i
    ];

    const rankColumns = ['', '', '', ''];
    const used = new Set([email, timestamp, name].filter(Boolean));

    rankPatterns.forEach((pat, idx) => {
      const match = headers.find((h) => !used.has(h) && pat.test(h));
      if (match) {
        rankColumns[idx] = match;
        used.add(match);
      }
    });

    const foundRankCount = rankColumns.filter(Boolean).length;

    // Check for Google Forms grid where columns are careers: "Question [Career Name]"
    const bracketCols = headers.filter(
      (h) => !used.has(h) && /\[.+\]\s*$/.test(h)
    );

    let mode = 'rank_columns';
    let careerColumns = [];

    if (foundRankCount >= 2) {
      mode = 'rank_columns';
    } else if (bracketCols.length >= 2) {
      mode = 'career_columns';
      careerColumns = bracketCols;
    } else {
      // Fallback: pick first 4 non-metadata columns as rank columns
      const remaining = headers.filter((h) => !used.has(h));
      for (let i = 0; i < 4 && i < remaining.length; i++) {
        rankColumns[i] = remaining[i];
      }
    }

    return {
      mode,
      email,
      timestamp,
      name,
      rankColumns,
      careerColumns
    };
  }

  /**
   * Extract career topic label from a bracketed Google Forms grid header like
   * "Rank your top 4 careers [Nursing / Healthcare]" -> "Nursing / Healthcare".
   */
  function extractBracketLabel(header) {
    const m = String(header || '').match(/\[([^\]]+)\]\s*$/);
    return m ? m[1].trim() : String(header || '').trim();
  }

  /**
   * Build structured student objects from parsed Master CSV + column mapping.
   */
  function buildMasterStudents(parsedCsv, colMap) {
    const idx = {};
    parsedCsv.headers.forEach((h, i) => {
      idx[h] = i;
    });

    const get = (row, colName) =>
      colName && idx[colName] !== undefined ? (row[idx[colName]] || '').trim() : '';

    const students = [];
    const seenEmails = new Set();

    parsedCsv.rows.forEach((row, rowIndex) => {
      const rawEmail = get(row, colMap.email);
      const normEmail = normalizeEmail(rawEmail);

      let fullName = '';
      if (colMap.firstName || colMap.lastName) {
        const first = get(row, colMap.firstName);
        const last = get(row, colMap.lastName);
        fullName = [first, last].filter(Boolean).join(' ').trim();
      } else {
        fullName = get(row, colMap.fullName);
      }

      if (!normEmail && !fullName) return;

      // Deduplicate identical email rows in master CSV if any
      if (normEmail && seenEmails.has(normEmail)) return;
      if (normEmail) seenEmails.add(normEmail);

      students.push({
        id: `stu_${rowIndex + 1}`,
        name: fullName || rawEmail,
        firstName: colMap.firstName ? get(row, colMap.firstName) : '',
        lastName: colMap.lastName ? get(row, colMap.lastName) : '',
        email: rawEmail,
        normEmail,
        grade: get(row, colMap.grade),
        homeroom: get(row, colMap.homeroom),
        studentId: get(row, colMap.studentId)
      });
    });

    return students;
  }

  /**
   * Parse Survey CSV rows into normalized response records.
   * Deduplicates multiple submissions by the same email (keeps latest row / latest timestamp).
   */
  function parseSurveyResponses(parsedCsv, surveyMap) {
    const idx = {};
    parsedCsv.headers.forEach((h, i) => {
      idx[h] = i;
    });

    const get = (row, colName) =>
      colName && idx[colName] !== undefined ? (row[idx[colName]] || '').trim() : '';

    const responses = [];
    const byEmail = new Map();

    parsedCsv.rows.forEach((row, rowIndex) => {
      const rawEmail = get(row, surveyMap.email);
      const normEmail = normalizeEmail(rawEmail);
      const rawName = get(row, surveyMap.name);
      const timestamp = get(row, surveyMap.timestamp);

      const choices = ['', '', '', ''];
      if (surveyMap.mode === 'career_columns') {
        const cols = surveyMap.careerColumns || [];
        for (const col of cols) {
          const val = get(row, col);
          const rankNum = parseRankNumber(val);
          if (rankNum && rankNum >= 1 && rankNum <= 4 && !choices[rankNum - 1]) {
            choices[rankNum - 1] = extractBracketLabel(col);
          }
        }
      } else {
        const cols = surveyMap.rankColumns || [];
        for (let r = 0; r < 4; r++) {
          if (cols[r]) {
            choices[r] = get(row, cols[r]);
          }
        }
      }

      // Deduplicate sequential rank choices while preserving priority order
      const cleanChoices = [];
      const seenChoice = new Set();
      for (const c of choices) {
        const trimmed = (c || '').trim();
        const key = normalizeText(trimmed);
        if (trimmed && !seenChoice.has(key)) {
          seenChoice.add(key);
          cleanChoices.push(trimmed);
        }
      }

      if (!normEmail && !rawName && cleanChoices.length === 0) return;

      const entry = {
        responseId: `resp_${rowIndex + 1}`,
        rowNumber: rowIndex + 2,
        email: rawEmail,
        normEmail,
        name: rawName,
        timestamp,
        choices: cleanChoices
      };

      if (normEmail) {
        const existing = byEmail.get(normEmail);
        if (existing) {
          // Compare timestamps if parseable, otherwise later row wins
          const tNew = Date.parse(timestamp);
          const tOld = Date.parse(existing.timestamp);
          if (isNaN(tNew) || isNaN(tOld) || tNew >= tOld) {
            entry.replacedDuplicateCount = (existing.replacedDuplicateCount || 0) + 1;
            byEmail.set(normEmail, entry);
          }
        } else {
          byEmail.set(normEmail, entry);
        }
      } else {
        responses.push(entry);
      }
    });

    const deduped = [...byEmail.values(), ...responses];
    return deduped;
  }

  /**
   * Match survey responses to master students primarily by email,
   * applying any manual overrides (surveyResponseId -> studentId).
   * Returns { matchedByStudentId, unmatchedResponses, missingStudents, duplicateCount }.
   */
  function matchStudentsAndSurvey(students, surveyResponses, manualLinks = {}) {
    const emailToStudent = new Map();
    const idToStudent = new Map();
    for (const s of students) {
      idToStudent.set(s.id, s);
      if (s.normEmail) {
        emailToStudent.set(s.normEmail, s);
      }
    }

    const matchedByStudentId = new Map();
    const unmatchedResponses = [];
    let duplicateCount = 0;

    for (const resp of surveyResponses) {
      if (resp.replacedDuplicateCount) {
        duplicateCount += resp.replacedDuplicateCount;
      }

      let student = null;
      let matchType = '';

      if (manualLinks[resp.responseId] && idToStudent.has(manualLinks[resp.responseId])) {
        student = idToStudent.get(manualLinks[resp.responseId]);
        matchType = 'manual';
      } else if (resp.normEmail && emailToStudent.has(resp.normEmail)) {
        student = emailToStudent.get(resp.normEmail);
        matchType = 'email';
      }

      if (student && !matchedByStudentId.has(student.id)) {
        matchedByStudentId.set(student.id, {
          response: resp,
          matchType
        });
      } else if (!student) {
        // Suggest closest unsubmitted student by email or name
        const suggestions = students
          .filter((st) => !matchedByStudentId.has(st.id))
          .map((st) => {
            const emailDist = resp.normEmail && st.normEmail
              ? editDistance(resp.normEmail.split('@')[0], st.normEmail.split('@')[0])
              : 99;
            const nameDist = resp.name && st.name
              ? editDistance(resp.name, st.name)
              : 99;
            return {
              studentId: st.id,
              name: st.name,
              email: st.email,
              score: Math.min(emailDist, nameDist)
            };
          })
          .filter((sg) => sg.score <= 6)
          .sort((a, b) => a.score - b.score)
          .slice(0, 3);

        unmatchedResponses.push({
          ...resp,
          suggestions
        });
      }
    }

    const missingStudents = students.filter((s) => !matchedByStudentId.has(s.id));

    return {
      matchedByStudentId,
      unmatchedResponses,
      missingStudents,
      duplicateCount
    };
  }

  /**
   * Collect all unique raw career choice strings from survey responses.
   */
  function extractSurveyTopics(surveyResponses) {
    const counts = new Map();
    for (const resp of surveyResponses) {
      resp.choices.forEach((choice, idx) => {
        const trimmed = (choice || '').trim();
        if (!trimmed) return;
        if (!counts.has(trimmed)) {
          counts.set(trimmed, { label: trimmed, totalMentions: 0, rank1Count: 0 });
        }
        const info = counts.get(trimmed);
        info.totalMentions++;
        if (idx === 0) info.rank1Count++;
      });
    }
    return [...counts.values()].sort((a, b) => b.rank1Count - a.rank1Count || b.totalMentions - a.totalMentions);
  }

  /**
   * Resolve a survey choice text to a normalized presenter topic key.
   * Uses explicit topicMap first, then exact normalized match, then substring/prefix match.
   */
  function resolveChoiceToTopic(choiceText, presenters, topicMap = {}) {
    if (!choiceText) return '';
    if (topicMap[choiceText]) return topicMap[choiceText];

    const norm = normalizeText(choiceText);
    const uniqueTopics = [...new Set(presenters.map((p) => p.topic.trim()).filter(Boolean))];

    for (const t of uniqueTopics) {
      if (normalizeText(t) === norm) return t;
    }

    // Try matching ignoring parentheticals like "Nursing (Dr. Smith)"
    const stripped = normalizeText(choiceText.replace(/\([^)]*\)/g, ''));
    for (const t of uniqueTopics) {
      if (normalizeText(t) === stripped) return t;
    }

    // Substring match if unambiguous
    const subMatches = uniqueTopics.filter((t) => {
      const nt = normalizeText(t);
      return nt.includes(norm) || norm.includes(nt);
    });
    if (subMatches.length === 1) return subMatches[0];

    return '';
  }

  /**
   * Seeded PRNG (Mulberry32) so tie-breaking is fair and reproducible.
   */
  function createRng(seed) {
    let a = (seed >>> 0) || 123456789;
    return function () {
      let t = (a += 0x6d2b79f5);
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleWithRng(arr, rng) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  /**
   * Compute target capacities for K rooms accommodating N students.
   * Respects optional room.maxCapacity while balancing rooms evenly.
   * tolerance: 0 = strict (±1), 1..3 = allow extra slack for popular rooms.
   */
  function computeRoomCapacities(totalStudents, rooms, tolerance = 0) {
    const K = rooms.length;
    if (K === 0) return [];

    const maxCaps = rooms.map((r) => {
      const cap = parseInt(r.maxCapacity, 10);
      return Number.isFinite(cap) && cap > 0 ? cap : Infinity;
    });

    const totalExplicitMax = maxCaps.reduce((sum, c) => sum + (c === Infinity ? 1e9 : c), 0);
    if (totalExplicitMax < totalStudents) {
      throw new Error(
        `Total room max capacity (${totalExplicitMax}) is less than total students (${totalStudents}). Increase room capacities or add a presenter.`
      );
    }

    // Water-filling even base capacities up to totalStudents
    const baseCaps = new Array(K).fill(0);
    let remaining = totalStudents;
    while (remaining > 0) {
      let added = false;
      for (let i = 0; i < K && remaining > 0; i++) {
        if (baseCaps[i] < maxCaps[i]) {
          baseCaps[i]++;
          remaining--;
          added = true;
        }
      }
      if (!added) break;
    }

    // If tolerance > 0, allow each room to expand by up to `tolerance` (capped by maxCaps),
    // while minTarget remains floor(totalStudents / K) - tolerance (floored at 0)
    // Note: min-cost flow fills exactly `totalStudents` slots, so we return both
    // `baseCaps` (for strict evenness) and `upperCaps` (with tolerance).
    const upperCaps = baseCaps.map((c, i) =>
      Math.min(maxCaps[i], c + Math.max(0, tolerance))
    );

    return {
      baseCaps,
      upperCaps,
      maxCaps
    };
  }

  /**
   * Successive Shortest Augmenting Path (SPFA / Bellman-Ford) Min-Cost Max-Flow solver.
   * Assigns `items` (students) to `rooms` (one room per student) minimizing total preference cost.
   */
  function solveMinCostAssignment(numStudents, numRooms, roomCaps, costMatrix, roomFillPenalty = null) {
    // Nodes: 0 = SOURCE, 1..numStudents = students, 1+numStudents..numStudents+numRooms = rooms, last = SINK
    const S = 0;
    const stuOffset = 1;
    const roomOffset = 1 + numStudents;
    const T = 1 + numStudents + numRooms;
    const V = T + 1;

    const adj = Array.from({ length: V }, () => []);

    const addEdge = (u, v, cap, cost) => {
      const fwd = { to: v, rev: adj[v].length, cap, cost, flow: 0 };
      const bwd = { to: u, rev: adj[u].length, cap: 0, cost: -cost, flow: 0 };
      adj[u].push(fwd);
      adj[v].push(bwd);
    };

    for (let i = 0; i < numStudents; i++) {
      addEdge(S, stuOffset + i, 1, 0);
      for (let r = 0; r < numRooms; r++) {
        addEdge(stuOffset + i, roomOffset + r, 1, costMatrix[i][r]);
      }
    }

    // Split each room's capacity into unit edges if a progressive room-fill penalty is desired
    // so that overflow/non-respondents spread evenly instead of filling Room 1 first!
    for (let r = 0; r < numRooms; r++) {
      const cap = roomCaps[r];
      if (roomFillPenalty) {
        for (let slot = 0; slot < cap; slot++) {
          addEdge(roomOffset + r, T, 1, roomFillPenalty(r, slot));
        }
      } else {
        addEdge(roomOffset + r, T, cap, 0);
      }
    }

    // Run SPFA for shortest augmenting paths
    const INF = 1e15;
    let totalFlow = 0;

    while (totalFlow < numStudents) {
      const dist = new Array(V).fill(INF);
      const prevNode = new Array(V).fill(-1);
      const prevEdge = new Array(V).fill(-1);
      const inQueue = new Array(V).fill(false);
      const queue = [S];
      dist[S] = 0;
      inQueue[S] = true;

      let head = 0;
      while (head < queue.length) {
        const u = queue[head++];
        inQueue[u] = false;
        const edges = adj[u];
        for (let eIdx = 0; eIdx < edges.length; eIdx++) {
          const e = edges[eIdx];
          if (e.cap - e.flow > 0 && dist[u] + e.cost < dist[e.to]) {
            dist[e.to] = dist[u] + e.cost;
            prevNode[e.to] = u;
            prevEdge[e.to] = eIdx;
            if (!inQueue[e.to]) {
              queue.push(e.to);
              inQueue[e.to] = true;
            }
          }
        }
      }

      if (dist[T] === INF) break;

      // Push 1 unit of flow along path
      let cur = T;
      while (cur !== S) {
        const p = prevNode[cur];
        const eIdx = prevEdge[cur];
        const e = adj[p][eIdx];
        e.flow += 1;
        adj[cur][e.rev].flow -= 1;
        cur = p;
      }
      totalFlow++;
    }

    // Read assignments
    const assignments = new Array(numStudents).fill(-1);
    for (let i = 0; i < numStudents; i++) {
      for (const e of adj[stuOffset + i]) {
        if (e.to >= roomOffset && e.to < T && e.flow === 1) {
          assignments[i] = e.to - roomOffset;
          break;
        }
      }
    }

    return assignments;
  }

  /**
   * Run full Career Fair schedule assignment.
   *
   * @param {Object} params
   * @param {Array} params.presenters - [{ id, topic, presenter, room, maxCapacity }]
   * @param {Array} params.students - [{ id, name, email, grade, homeroom, studentId }]
   * @param {Map} params.matchedByStudentId - Map(studentId -> { response, matchType })
   * @param {Object} params.topicMap - optional { rawSurveyChoice: presenterTopic }
   * @param {Object} params.options - { sessions: 1, tolerance: 0, seed: 42 }
   */
  function generateSchedule({
    presenters,
    students,
    matchedByStudentId,
    topicMap = {},
    options = {}
  }) {
    const sessions = Math.max(1, Math.min(4, parseInt(options.sessions, 10) || 1));
    const tolerance = Math.max(0, Math.min(5, parseInt(options.tolerance, 10) || 0));
    const seed = options.seed !== undefined ? options.seed : 42;

    if (!presenters || presenters.length === 0) {
      throw new Error('Please add at least one presenter/career topic before generating.');
    }
    if (!students || students.length === 0) {
      throw new Error('Please upload a Master Student CSV before generating.');
    }
    if (sessions > presenters.length) {
      throw new Error(
        `Number of sessions (${sessions}) cannot exceed number of career rooms (${presenters.length}).`
      );
    }

    const uniqueTopics = new Set(presenters.map((p) => normalizeText(p.topic)));
    if (sessions > uniqueTopics.size) {
      throw new Error(
        `Number of sessions (${sessions}) exceeds unique career topics (${uniqueTopics.size}).`
      );
    }

    const rng = createRng(seed);
    const { baseCaps, upperCaps } = computeRoomCapacities(
      students.length,
      presenters,
      tolerance
    );

    // Precompute each student's ranked topic list (up to 4)
    const studentPrefs = students.map((st) => {
      const match = matchedByStudentId.get(st.id);
      if (!match) {
        return {
          student: st,
          hasSurvey: false,
          matchType: 'none',
          rawChoices: [],
          rankedTopics: []
        };
      }
      const rawChoices = match.response.choices || [];
      const resolved = [];
      const seen = new Set();
      for (const rc of rawChoices) {
        const topic = resolveChoiceToTopic(rc, presenters, topicMap);
        const key = normalizeText(topic);
        if (topic && !seen.has(key)) {
          seen.add(key);
          resolved.push(topic);
        }
      }
      return {
        student: st,
        hasSurvey: true,
        matchType: match.matchType,
        rawChoices,
        rankedTopics: resolved
      };
    });

    // Rank costs (all exact integers to avoid floating-point cycles in SPFA):
    // Rank 1 = 0, Rank 2 = 250,000, Rank 3 = 700,000, Rank 4 = 1,400,000,
    // Unranked (survey) = 4,000,000, Non-survey = 20,000,000
    const RANK_COSTS = [0, 250000, 700000, 1400000];
    const SURVEY_UNRANKED_COST = 4000000;
    const NON_SURVEY_COST = 20000000;
    const FORBIDDEN_COST = 1000000000;

    // Shuffle student order once for fair tie-breaking; track cumulative cost across sessions
    const orderedIndices = shuffleWithRng(
      studentPrefs.map((_, idx) => idx),
      rng
    );

    // Track assigned topics/rooms per student across sessions
    const studentAssignments = students.map(() => []);
    const cumulativeDisutility = new Array(students.length).fill(0);
    const sessionRoomCounts = [];

    for (let s = 0; s < sessions; s++) {
      // On later sessions, sort students so anyone who got a worse rank earlier gets slight tie-break priority
      const sessionOrder = orderedIndices.slice().sort((a, b) => {
        return cumulativeDisutility[b] - cumulativeDisutility[a];
      });

      const costMatrix = sessionOrder.map((stuIdx, pos) => {
        const pref = studentPrefs[stuIdx];
        const prevTopics = new Set(
          studentAssignments[stuIdx].map((a) => normalizeText(presenters[a.roomIndex].topic))
        );

        return presenters.map((room, rIdx) => {
          if (prevTopics.has(normalizeText(room.topic))) {
            return FORBIDDEN_COST;
          }
          // Tiny integer tie-breaker based on shuffled position so equal-cost ties follow fair random order
          const tieBreak = pos;
          if (!pref.hasSurvey) {
            return NON_SURVEY_COST + tieBreak;
          }
          const rankIdx = pref.rankedTopics.findIndex(
            (t) => normalizeText(t) === normalizeText(room.topic)
          );
          if (rankIdx !== -1 && rankIdx < 4) {
            return RANK_COSTS[rankIdx] + tieBreak;
          }
          return SURVEY_UNRANKED_COST + tieBreak;
        });
      });

      // Progressive integer room fill penalty encourages exact evenness up to baseCaps[r].
      // When tolerance > 0, slots below (baseCaps[r] - tolerance) get a bonus so no room
      // drops too far below average, while slots above baseCaps[r] incur a small penalty
      // so rooms only expand when it genuinely improves student preference ranks.
      const roomFillPenalty = (rIdx, slot) => {
        const minTarget = Math.max(0, baseCaps[rIdx] - tolerance);
        if (tolerance > 0 && slot < minTarget) {
          return -6000000 + slot * 500;
        }
        if (slot >= baseCaps[rIdx]) {
          return 120000 + (slot - baseCaps[rIdx]) * 80000;
        }
        return slot * 500;
      };

      const assignedInOrder = solveMinCostAssignment(
        sessionOrder.length,
        presenters.length,
        upperCaps,
        costMatrix,
        roomFillPenalty
      );

      const counts = new Array(presenters.length).fill(0);
      assignedInOrder.forEach((roomIdx, pos) => {
        const stuIdx = sessionOrder[pos];
        const pref = studentPrefs[stuIdx];
        const room = presenters[roomIdx];
        counts[roomIdx]++;

        let choiceGot = 'No Survey';
        let choiceRank = null;
        if (pref.hasSurvey) {
          const rPos = pref.rankedTopics.findIndex(
            (t) => normalizeText(t) === normalizeText(room.topic)
          );
          if (rPos !== -1) {
            choiceRank = rPos + 1;
            choiceGot = `Choice #${choiceRank}`;
            cumulativeDisutility[stuIdx] += RANK_COSTS[rPos];
          } else {
            choiceGot = 'Placed (Space Available)';
            cumulativeDisutility[stuIdx] += SURVEY_UNRANKED_COST;
          }
        } else {
          cumulativeDisutility[stuIdx] += NON_SURVEY_COST;
        }

        studentAssignments[stuIdx].push({
          session: s + 1,
          roomIndex: roomIdx,
          roomId: room.id,
          topic: room.topic,
          presenter: room.presenter,
          roomName: room.room,
          choiceRank,
          choiceGot
        });
      });

      sessionRoomCounts.push(counts);
    }

    // Build summary stats
    const stats = computeScheduleStats(
      presenters,
      studentPrefs,
      studentAssignments,
      sessionRoomCounts,
      baseCaps,
      sessions
    );

    return {
      sessions,
      presenters,
      baseCaps,
      upperCaps,
      studentRecords: studentPrefs.map((pref, i) => ({
        ...pref.student,
        hasSurvey: pref.hasSurvey,
        matchType: pref.matchType,
        rawChoices: pref.rawChoices,
        rankedTopics: pref.rankedTopics,
        assignments: studentAssignments[i]
      })),
      sessionRoomCounts,
      stats
    };
  }

  function computeScheduleStats(
    presenters,
    studentPrefs,
    studentAssignments,
    sessionRoomCounts,
    baseCaps,
    sessions
  ) {
    let surveyStudents = 0;
    let nonSurveyStudents = 0;
    const rankCounts = { 1: 0, 2: 0, 3: 0, 4: 0, overflow: 0, noSurvey: 0 };

    studentPrefs.forEach((pref, idx) => {
      if (pref.hasSurvey) surveyStudents++;
      else nonSurveyStudents++;

      for (const a of studentAssignments[idx]) {
        if (!pref.hasSurvey) {
          rankCounts.noSurvey++;
        } else if (a.choiceRank >= 1 && a.choiceRank <= 4) {
          rankCounts[a.choiceRank]++;
        } else {
          rankCounts.overflow++;
        }
      }
    });

    const totalAssignments = studentPrefs.length * sessions;
    const totalSurveyAssignments = surveyStudents * sessions;

    const minRoomSize = Math.min(...sessionRoomCounts.flat());
    const maxRoomSize = Math.max(...sessionRoomCounts.flat());

    return {
      totalStudents: studentPrefs.length,
      sessions,
      totalAssignments,
      surveyStudents,
      nonSurveyStudents,
      totalSurveyAssignments,
      rankCounts,
      pctRank1:
        totalSurveyAssignments > 0
          ? Math.round((rankCounts[1] / totalSurveyAssignments) * 100)
          : 0,
      pctTop2:
        totalSurveyAssignments > 0
          ? Math.round(((rankCounts[1] + rankCounts[2]) / totalSurveyAssignments) * 100)
          : 0,
      pctTop4:
        totalSurveyAssignments > 0
          ? Math.round(
              ((rankCounts[1] + rankCounts[2] + rankCounts[3] + rankCounts[4]) /
                totalSurveyAssignments) *
                100
            )
          : 0,
      minRoomSize,
      maxRoomSize,
      roomSpread: maxRoomSize - minRoomSize,
      targetAvg: (studentPrefs.length / presenters.length).toFixed(1)
    };
  }

  /**
   * Recompute stats after manual student room moves in the UI.
   */
  function recalculateScheduleStats(schedule) {
    const { presenters, studentRecords, baseCaps, sessions } = schedule;
    const sessionRoomCounts = Array.from({ length: sessions }, () =>
      new Array(presenters.length).fill(0)
    );

    const roomIndexById = new Map();
    presenters.forEach((p, idx) => roomIndexById.set(p.id, idx));

    studentRecords.forEach((rec) => {
      rec.assignments.forEach((a, sIdx) => {
        const rIdx = roomIndexById.get(a.roomId);
        if (rIdx !== undefined) {
          a.roomIndex = rIdx;
          a.topic = presenters[rIdx].topic;
          a.presenter = presenters[rIdx].presenter;
          a.roomName = presenters[rIdx].room;
          sessionRoomCounts[sIdx][rIdx]++;
        }
        if (!rec.hasSurvey) {
          a.choiceRank = null;
          a.choiceGot = 'No Survey';
        } else {
          const rankIdx = rec.rankedTopics.findIndex(
            (t) => normalizeText(t) === normalizeText(a.topic)
          );
          if (rankIdx !== -1 && rankIdx < 4) {
            a.choiceRank = rankIdx + 1;
            a.choiceGot = `Choice #${a.choiceRank}`;
          } else {
            a.choiceRank = null;
            a.choiceGot = 'Placed (Space Available)';
          }
        }
      });
    });

    schedule.sessionRoomCounts = sessionRoomCounts;
    schedule.stats = computeScheduleStats(
      presenters,
      studentRecords,
      studentRecords.map((r) => r.assignments),
      sessionRoomCounts,
      baseCaps,
      sessions
    );
    return schedule;
  }

  return {
    parseCSV,
    toCSV,
    normalizeEmail,
    normalizeText,
    editDistance,
    detectStudentColumns,
    detectSurveyColumns,
    extractBracketLabel,
    buildMasterStudents,
    parseSurveyResponses,
    matchStudentsAndSurvey,
    extractSurveyTopics,
    resolveChoiceToTopic,
    computeRoomCapacities,
    generateSchedule,
    recalculateScheduleStats
  };
});
