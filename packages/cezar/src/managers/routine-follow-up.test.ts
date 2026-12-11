import { describe, expect, it } from 'vitest';
import { readRoutineFollowUps } from './routine-follow-up.ts';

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
