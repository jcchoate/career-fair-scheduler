const test = require('node:test');
const assert = require('node:assert/strict');
const CS = require('../scheduler.js');

test('parseCSV handles BOM, quoted commas, escaped quotes, and CRLF', () => {
  const raw =
    '\uFEFF"First Name","Last Name","Email","Notes"\r\n' +
    'Alex,"Rivera, Jr.",alex@school.edu,"Said ""hello"""\r\n' +
    'Bella,Smith,bella@school.edu,Plain\r\n';

  const parsed = CS.parseCSV(raw);
  assert.deepEqual(parsed.headers, ['First Name', 'Last Name', 'Email', 'Notes']);
  assert.equal(parsed.rows.length, 2);
  assert.deepEqual(parsed.rows[0], ['Alex', 'Rivera, Jr.', 'alex@school.edu', 'Said "hello"']);
  assert.deepEqual(parsed.rows[1], ['Bella', 'Smith', 'bella@school.edu', 'Plain']);

  const roundTrip = CS.parseCSV(CS.toCSV(parsed.headers, parsed.rows));
  assert.deepEqual(roundTrip, parsed);
});

test('detectSurveyColumns and parseSurveyResponses handle Google Forms rank columns & duplicate timestamps', () => {
  const csv = [
    'Timestamp,Email Address,Full Name,1st Choice,2nd Choice,3rd Choice,4th Choice',
    '11/18/2026 09:00:00,ALEX@SCHOOL.EDU,Alex R,Nursing,Welding,Law,Culinary',
    '11/18/2026 09:05:00,alex@school.edu,Alex R,Software,Nursing,Welding,Law',
    '11/18/2026 09:10:00,bella@gmail.com,Bella S,Culinary,Law,Nursing,Welding'
  ].join('\n');

  const parsed = CS.parseCSV(csv);
  const colMap = CS.detectSurveyColumns(parsed.headers);
  assert.equal(colMap.mode, 'rank_columns');
  assert.equal(colMap.email, 'Email Address');

  const responses = CS.parseSurveyResponses(parsed, colMap);
  assert.equal(responses.length, 2);

  const alexResp = responses.find((r) => r.normEmail === 'alex@school.edu');
  assert.ok(alexResp);
  assert.equal(alexResp.replacedDuplicateCount, 1);
  assert.deepEqual(alexResp.choices, ['Software', 'Nursing', 'Welding', 'Law']);
});

test('detectSurveyColumns and parseSurveyResponses handle Google Forms career-grid layout', () => {
  const csv = [
    'Timestamp,Email Address,Rank [Nursing],Rank [Software],Rank [Welding],Rank [Culinary]',
    '11/18/2026 09:00:00,s1@school.edu,2nd Choice,1st Choice,4th Choice,3rd Choice'
  ].join('\n');

  const parsed = CS.parseCSV(csv);
  const colMap = CS.detectSurveyColumns(parsed.headers);
  assert.equal(colMap.mode, 'career_columns');
  assert.equal(colMap.careerColumns.length, 4);

  const responses = CS.parseSurveyResponses(parsed, colMap);
  assert.equal(responses.length, 1);
  assert.deepEqual(responses[0].choices, ['Software', 'Nursing', 'Culinary', 'Welding']);
});

test('email matching identifies missing non-respondents and supports manual link overrides', () => {
  const students = [
    { id: 's1', name: 'Alex Rivera', email: 'alex@school.edu', normEmail: 'alex@school.edu' },
    { id: 's2', name: 'Bella Smith', email: 'bella@school.edu', normEmail: 'bella@school.edu' },
    { id: 's3', name: 'Caleb Jones', email: 'caleb@school.edu', normEmail: 'caleb@school.edu' }
  ];

  const responses = [
    { responseId: 'r1', email: 'ALEX@school.edu', normEmail: 'alex@school.edu', name: 'Alex', choices: ['Nursing'] },
    { responseId: 'r2', email: 'bella.personal@gmail.com', normEmail: 'bella.personal@gmail.com', name: 'Bella Smith', choices: ['Welding'] }
  ];

  const m1 = CS.matchStudentsAndSurvey(students, responses, {});
  assert.equal(m1.matchedByStudentId.size, 1);
  assert.equal(m1.unmatchedResponses.length, 1);
  assert.equal(m1.missingStudents.length, 2);
  assert.equal(m1.unmatchedResponses[0].suggestions[0].studentId, 's2');

  const m2 = CS.matchStudentsAndSurvey(students, responses, { r2: 's2' });
  assert.equal(m2.matchedByStudentId.size, 2);
  assert.equal(m2.unmatchedResponses.length, 0);
  assert.deepEqual(m2.missingStudents.map((s) => s.id), ['s3']);
});

test('scheduler prioritizes survey ranks over non-respondents and divides rooms strictly evenly', () => {
  const presenters = [
    { id: 'p1', topic: 'Software', presenter: 'A', room: '101', maxCapacity: null },
    { id: 'p2', topic: 'Nursing', presenter: 'B', room: '102', maxCapacity: null },
    { id: 'p3', topic: 'Welding', presenter: 'C', room: '103', maxCapacity: null },
    { id: 'p4', topic: 'Culinary', presenter: 'D', room: '104', maxCapacity: null }
  ];

  // 40 students: 30 filled out survey (20 want Software #1, 10 want Nursing #1),
  // 10 did NOT fill out the survey.
  const students = [];
  const matched = new Map();

  for (let i = 0; i < 40; i++) {
    const id = `s_${i}`;
    students.push({ id, name: `Student ${i}`, email: `s${i}@school.edu`, normEmail: `s${i}@school.edu` });
    if (i < 20) {
      matched.set(id, {
        matchType: 'email',
        response: { choices: ['Software', 'Welding', 'Culinary', 'Nursing'] }
      });
    } else if (i < 30) {
      matched.set(id, {
        matchType: 'email',
        response: { choices: ['Nursing', 'Culinary', 'Welding', 'Software'] }
      });
    }
  }

  const sched = CS.generateSchedule({
    presenters,
    students,
    matchedByStudentId: matched,
    options: { sessions: 1, tolerance: 0, seed: 42 }
  });

  // Strict even: 40 students / 4 rooms = exactly 10 per room
  assert.deepEqual(sched.sessionRoomCounts[0], [10, 10, 10, 10]);
  assert.equal(sched.stats.minRoomSize, 10);
  assert.equal(sched.stats.maxRoomSize, 10);

  // All 10 Nursing #1 respondents must get Nursing (non-respondents must NOT steal Nursing or Software spots)
  const nursingRoomMembers = sched.studentRecords.filter(
    (r) => r.assignments[0].topic === 'Nursing'
  );
  assert.ok(nursingRoomMembers.every((r) => r.hasSurvey && r.assignments[0].choiceRank === 1));

  // All 10 Software spots must go to Software #1 survey respondents
  const softwareMembers = sched.studentRecords.filter(
    (r) => r.assignments[0].topic === 'Software'
  );
  assert.ok(softwareMembers.every((r) => r.hasSurvey && r.assignments[0].choiceRank === 1));

  // The remaining 10 Software-#1 overflow respondents should get their #2 choice (Welding)
  const overflowSoftware = sched.studentRecords.filter(
    (r, idx) => idx < 20 && r.assignments[0].topic !== 'Software'
  );
  assert.equal(overflowSoftware.length, 10);
  assert.ok(overflowSoftware.every((r) => r.assignments[0].topic === 'Welding' && r.assignments[0].choiceRank === 2));

  // All 10 non-respondents must land in Culinary (where space was left)
  const nonSurvey = sched.studentRecords.filter((r) => !r.hasSurvey);
  assert.equal(nonSurvey.length, 10);
  assert.ok(nonSurvey.every((r) => r.assignments[0].topic === 'Culinary'));
});

test('multi-session rotations never repeat a career topic for any student and stay evenly balanced', () => {
  const presenters = [
    { id: 'p1', topic: 'Software', presenter: 'A', room: '101', maxCapacity: null },
    { id: 'p2', topic: 'Nursing', presenter: 'B', room: '102', maxCapacity: null },
    { id: 'p3', topic: 'Welding', presenter: 'C', room: '103', maxCapacity: null },
    { id: 'p4', topic: 'Culinary', presenter: 'D', room: '104', maxCapacity: null },
    { id: 'p5', topic: 'Law', presenter: 'E', room: '105', maxCapacity: null }
  ];

  const students = [];
  const matched = new Map();
  const topics = presenters.map((p) => p.topic);

  for (let i = 0; i < 53; i++) {
    const id = `stu_${i}`;
    students.push({ id, name: `Student ${i}`, email: `stu${i}@school.edu`, normEmail: `stu${i}@school.edu` });
    if (i < 42) {
      matched.set(id, {
        matchType: 'email',
        response: {
          choices: [
            topics[i % 5],
            topics[(i + 1) % 5],
            topics[(i + 2) % 5],
            topics[(i + 3) % 5]
          ]
        }
      });
    }
  }

  const sched = CS.generateSchedule({
    presenters,
    students,
    matchedByStudentId: matched,
    options: { sessions: 3, tolerance: 0, seed: 7 }
  });

  // 53 students / 5 rooms -> each session has rooms of size 10 or 11
  for (const counts of sched.sessionRoomCounts) {
    const min = Math.min(...counts);
    const max = Math.max(...counts);
    assert.ok(max - min <= 1, `Expected strict balance <=1, got ${counts}`);
    assert.equal(counts.reduce((a, b) => a + b, 0), 53);
  }

  // Every student must have 3 distinct topics
  for (const rec of sched.studentRecords) {
    assert.equal(rec.assignments.length, 3);
    const uniqueTopics = new Set(rec.assignments.map((a) => a.topic));
    assert.equal(uniqueTopics.size, 3, `Duplicate topic assigned to ${rec.name}`);
  }
});

test('tolerance > 0 improves top-choice satisfaction while respecting maxCapacity and bounds', () => {
  const presenters = [
    { id: 'p1', topic: 'Popular', presenter: 'A', room: '101', maxCapacity: null },
    { id: 'p2', topic: 'Second', presenter: 'B', room: '102', maxCapacity: null },
    { id: 'p3', topic: 'Third', presenter: 'C', room: '103', maxCapacity: null }
  ];

  const students = [];
  const matched = new Map();
  for (let i = 0; i < 30; i++) {
    const id = `s_${i}`;
    students.push({ id, name: `S${i}`, email: `s${i}@school.edu`, normEmail: `s${i}@school.edu` });
    matched.set(id, {
      matchType: 'email',
      response: { choices: i < 20 ? ['Popular', 'Second', 'Third'] : ['Second', 'Third', 'Popular'] }
    });
  }

  const schedStrict = CS.generateSchedule({
    presenters,
    students,
    matchedByStudentId: matched,
    options: { sessions: 1, tolerance: 0, seed: 1 }
  });
  const schedFlex = CS.generateSchedule({
    presenters,
    students,
    matchedByStudentId: matched,
    options: { sessions: 1, tolerance: 2, seed: 1 }
  });

  assert.equal(schedStrict.sessionRoomCounts[0][0], 10);
  assert.equal(schedFlex.sessionRoomCounts[0][0], 12);
  assert.ok(schedFlex.stats.rankCounts[1] > schedStrict.stats.rankCounts[1]);
  assert.ok(schedFlex.stats.minRoomSize >= 8);
});

test('maxCapacity is respected and recalculateScheduleStats updates counts after manual move', () => {
  const presenters = [
    { id: 'p1', topic: 'SmallRoom', presenter: 'A', room: '101', maxCapacity: 2 },
    { id: 'p2', topic: 'BigRoom', presenter: 'B', room: '102', maxCapacity: null }
  ];
  const students = Array.from({ length: 10 }, (_, i) => ({
    id: `s_${i}`,
    name: `Student ${i}`,
    email: `s${i}@school.edu`,
    normEmail: `s${i}@school.edu`
  }));
  const matched = new Map();
  students.forEach((s) => {
    matched.set(s.id, {
      matchType: 'email',
      response: { choices: ['SmallRoom', 'BigRoom'] }
    });
  });

  const sched = CS.generateSchedule({
    presenters,
    students,
    matchedByStudentId: matched,
    options: { sessions: 1, tolerance: 0, seed: 3 }
  });

  assert.deepEqual(sched.sessionRoomCounts[0], [2, 8]);

  // Manually move one student from BigRoom to SmallRoom and recalculate
  const bigStu = sched.studentRecords.find((r) => r.assignments[0].roomId === 'p2');
  bigStu.assignments[0].roomId = 'p1';
  CS.recalculateScheduleStats(sched);
  assert.deepEqual(sched.sessionRoomCounts[0], [3, 7]);
  assert.equal(sched.stats.rankCounts[1], 3);
});
