import { execFile } from 'node:child_process';
import { parseReviewThreadSelection } from '@open-mercato/cezar-contract';
import type { ApprovedReview } from '../managers/review-publish-receipts.ts';
import { selectedReviewDraft } from './forge/review-publish-task.ts';

// Like the desktop's CLI install confirmation, use the system dialog on macOS.
// Pass the draft on stdin to fixed code, and display it as scrollable plain text.
const CONFIRM_REVIEW = String.raw`
ObjC.import('AppKit')
const data = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile
const text = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)
const app = $.NSApplication.sharedApplication
app.setActivationPolicy($.NSApplicationActivationPolicyAccessory)
const alert = $.NSAlert.alloc.init
alert.setMessageText('Publish this GitHub review?')
alert.setInformativeText('Review the exact destination and content before choosing Publish.')
const scroll = $.NSScrollView.alloc.initWithFrame($.NSMakeRect(0, 0, 540, 300))
scroll.setHasVerticalScroller(true)
const view = $.NSTextView.alloc.initWithFrame($.NSMakeRect(0, 0, 525, 300))
view.setEditable(false)
view.setMinSize($.NSMakeSize(0, 300))
view.setMaxSize($.NSMakeSize(525, 10000000))
view.setVerticallyResizable(true)
view.setHorizontallyResizable(false)
view.textContainer.setWidthTracksTextView(true)
scroll.setDocumentView(view)
view.setString(text)
alert.setAccessoryView(scroll)
const publish = alert.addButtonWithTitle('Publish')
publish.setKeyEquivalent('')
const cancel = alert.addButtonWithTitle('Cancel')
cancel.setKeyEquivalent('\r')
app.activateIgnoringOtherApps(true)
alert.runModal === $.NSAlertFirstButtonReturn ? 'publish' : 'cancel'
`;

export type NativeReviewConfirmation = (details: string) => Promise<boolean>;

export function macReviewConfirmation(details: string): Promise<boolean> {
  if (process.platform !== 'darwin' || process.env.CEZ_DRY_RUN === '1') return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', CONFIRM_REVIEW], {
      timeout: 90_000, maxBuffer: 4096,
    }, (error, stdout) => resolve(!error && stdout.trim() === 'publish'));
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(details, 'utf8');
  });
}

export function reviewConfirmationDetails(approval: ApprovedReview) {
  const { receipt, answer } = approval;
  const { body, comments } = selectedReviewDraft(approval);
  const threads = parseReviewThreadSelection(answer);
  if (threads === null) throw new Error('The review contains invalid thread selections.');
  const action = { approve: 'Approve', comment: 'Comment', 'request-changes': 'Request changes' }[receipt.action];
  return [
    `${action} on ${receipt.prUrl}`,
    `Reviewed commit: ${receipt.headSha}`,
    `Review task: ${receipt.report}`,
    body === undefined ? 'No review summary' : `Review summary:\n${body}`,
    ...comments.map((comment) => `Comment at ${comment.path}:${comment.line} (${comment.side}):\n${comment.body}`),
    ...(threads ? [`Resolve these review threads:\n${threads.ids.join('\n')}`] : []),
  ].join('\n\n');
}
