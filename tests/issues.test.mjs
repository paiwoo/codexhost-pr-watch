import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIssues } from '../backend/issues.mjs';
const id = 'I_1',
  uid = 'U_1';
const c = (body, mine = false) => ({
  __typename: 'IssueComment',
  id: 'C_' + body,
  url: 'https://github.com/a/r/issues/7#issuecomment-' + body,
  body,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  viewerDidAuthor: mine,
  authorAssociation: mine ? 'OWNER' : 'NONE',
  author: { login: mine ? 'me' : 'other', __typename: 'User' },
});
function fake() {
  return async (args) => {
    if (args[0] === 'graphql') {
      const viewer = { id: uid, login: 'me' };
      if (args[2].includes('ContributionSearch'))
        return {
          data: {
            viewer,
            search: { issueCount: 1, nodes: [{ __typename: 'Issue', id }], pageInfo: { hasNextPage: false } },
          },
        };
      if (args[2].includes('ContributionScope'))
        return {
          data: {
            viewer,
            node: {
              __typename: 'Issue',
              id,
              state: 'OPEN',
              viewerDidAuthor: true,
              repository: { visibility: 'PUBLIC' },
            },
          },
        };
      if (args[2].includes('ContributionViewer')) return { data: { viewer: { id: uid, login: 'me' } } };
      return {
        data: {
          viewer: { id: uid, login: 'me' },
          node: {
            __typename: 'Issue',
            id,
            number: 7,
            stateReason: null,
            closedByPullRequestsReferences: { totalCount: 0, nodes: [] },
            title: 'sample',
            state: 'OPEN',
            updatedAt: '2026-01-01T00:00:00Z',
            viewerDidAuthor: true,
            repository: { nameWithOwner: 'a/r', visibility: 'PUBLIC' },
            timelineItems: { totalCount: 2, pageInfo: { hasNextPage: false }, nodes: [c('1'), c('2', true)] },
          },
        },
      };
    }
    throw Error('unexpected request');
  };
}
test('Issue refresh is paged, read-only, deduplicated and manually bindable', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'iw-')),
    x = createIssues(dir, fake());
  let v = await x.handle('issuesList', {});
  assert.equal(v.total, 0);
  let r = await x.handle('issuesRefresh', { revision: 0 });
  while (r.token) r = await x.handle('issuesRefresh', { revision: 0, token: r.token });
  assert.equal(r.total, 1);
  assert.equal(r.rows[0].count, 2);
  assert.equal(r.rows[0].reviewed, false);
  let row = r.rows[0];
  r = await x.handle('issuesBind', {
    revision: r.revision,
    id: row.id,
    event: 'C_2',
    thread: '00000000-0000-4000-8000-000000000001',
  });
  assert.equal(r.rows[0].events[1].thread, '00000000-0000-4000-8000-000000000001');
  assert.equal(
    (
      await x.handle('issuesBind', {
        revision: r.revision,
        id: row.id,
        event: 'C_1',
        thread: '00000000-0000-4000-8000-000000000001',
      })
    ).problem,
    'invalid',
  );
  assert.equal(JSON.parse(readFileSync(join(dir, 'issues-v1.json'))).rows.length, 1);
  x.stop();
});
