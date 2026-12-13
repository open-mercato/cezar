import { describe, expect, it } from 'vitest';
import { jobRoutineFollowUpInstructions, readRoutineFollowUps, routineFollowUpInstructions } from './routine-follow-up.ts';

describe('readRoutineFollowUps', () => {
  it('keeps the report and records only valid follow-up markers', () => {
    const text = [
      'Daily notes brief for Thursday.',
      'CEZ:ROUTINE-FOLLOW-UP {"state":"action","key":"library-card","title":"Renew the community library card","evidence":"The card expires Friday."}',
      'CEZ:ROUTINE-FOLLOW-UP {"state":"resolved","key":"garden-plot","evidence":"The reservation is confirmed."}',
      'CEZ:ROUTINE-FOLLOW-UP {"state":"action","key":"library-card","title":"Renew it at the desk","evidence":"The portal still shows the old expiry.","url":"https://library.example.com/renew"}',
      'CEZ:ROUTINE-FOLLOW-UP {"state":"action","title":"Missing key"}',
      'CEZ:DONE',
    ].join('\n');
    expect(readRoutineFollowUps(text)).toEqual({
      text: 'Daily notes brief for Thursday.\nCEZ:ROUTINE-FOLLOW-UP {"state":"action","title":"Missing key"}\nCEZ:DONE',
      followUps: [
        {
          state: 'action', key: 'library-card', title: 'Renew it at the desk',
          evidence: 'The portal still shows the old expiry.', url: 'https://library.example.com/renew',
        },
        { state: 'resolved', key: 'garden-plot', evidence: 'The reservation is confirmed.' },
      ],
    });
  });
});

describe('routine follow-up instructions', () => {
  const replaces = 'newest run replaces the items its earlier runs listed';
  const quiet = 'Outside a brief, unchanged findings, skipped checks and unverified outcomes need no marker.';
  const cardOnly = 'Never add a line whose only action is to approve or answer something that already has a card';

  it('tells task routines to stay quiet on unchanged findings, without the job-pass replacement', () => {
    expect(routineFollowUpInstructions).toContain(quiet);
    expect(routineFollowUpInstructions).toContain(cardOnly);
    expect(routineFollowUpInstructions).not.toContain(replaces);
  });

  it('tells manager-job routines that their newest pass replaces the earlier lists', () => {
    expect(jobRoutineFollowUpInstructions.startsWith(routineFollowUpInstructions)).toBe(true);
    expect(jobRoutineFollowUpInstructions).toContain(replaces);
    expect(jobRoutineFollowUpInstructions).toContain('work still open is not an unchanged finding, so list it again');
  });
});
