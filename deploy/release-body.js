// Prints the text for a GitHub release from release-notes.json, so the notes a person reads before installing are the
// same ones the app shows afterwards. Usage: node deploy/release-body.js v1.2.3
// It stops with an error when the version has no notes, so a release cannot go out without them.
const fs = require('fs'), path = require('path');

function bodyFor(notes, version) {
  const v = String(version || '').replace(/^v/i, '');
  const n = (Array.isArray(notes) ? notes : []).find(x => x && x.version === v);
  if (!n) return null;
  return [n.summary, '', ...(n.changes || []).map(c => '- ' + c)].join('\n').trim() + '\n';
}

if (require.main === module) {
  const notes = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'release-notes.json'), 'utf8'));
  const body = bodyFor(notes, process.argv[2]);
  if (!body) { console.error('release-notes.json has no entry for ' + process.argv[2] + '. Add one before releasing.'); process.exit(1); }
  process.stdout.write(body);
}

module.exports = { bodyFor };
