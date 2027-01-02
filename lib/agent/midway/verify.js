import { verifyText } from '../review/verify.js';
import { isIgnoredFactKey, projectModelVisibleSources, readFactEnvelope } from '../review/factEnvelope.js';
import { createMidwayVerifier, sanitizeToolSourceForVerify } from './verifyCore.js';

const defaultVerifier = createMidwayVerifier({
  verifyText,
  isIgnoredFactKey,
  projectModelVisibleSources,
  readFactEnvelope,
});

export { sanitizeToolSourceForVerify };
export const shownToolText = defaultVerifier.shownToolText;
export const verifyMidwayReply = defaultVerifier.verifyMidwayReply;
