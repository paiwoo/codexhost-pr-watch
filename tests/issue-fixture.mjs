export function sample(count = 4) {
  const f = {
    calls: [],
    user: { id: 'U', login: 'demo' },
    numbers: Array.from({ length: count }, (_, i) => [10476, 9190, 2386, 2396][i] ?? 5000 + i),
    closed: false,
    body: 'Could you provide evidence? <img src=x>',
    events: 27,
  };
  f.read = async (args) => {
    f.calls.push(args);
    if (f.fail) throw Error(f.fail);
    const viewer = f.user;
    if (args[2].includes('ContributionSearch')) {
      const list = f.numbers.filter((n) => !(f.closed && n === 10476));
      const start = Number(args.find((a) => a.startsWith('after='))?.slice(6) || 0);
      return {
        data: {
          viewer,
          search: {
            issueCount: list.length + (f.partial ? 1 : 0),
            pageInfo: { hasNextPage: start + 100 < list.length, endCursor: String(start + 100) },
            nodes: list.slice(start, start + 100).map((n) => ({ __typename: 'Issue', id: 'I' + n })),
          },
        },
      };
    }
    const id = args.find((a) => a.startsWith('id='))?.slice(3);
    if (!id) return { data: { viewer } };
    if (args[2].includes('ContributionScope')) {
      const node = {
        __typename: 'Issue',
        id,
        viewerDidAuthor: true,
        state: f.closed && id === 'I10476' ? 'CLOSED' : 'OPEN',
        repository: { visibility: 'PUBLIC' },
      };
      const result = { data: { viewer, node } };
      f.scope?.(result);
      return result;
    }
    const number = Number(id.slice(1)),
      repo = 'sample/atlas',
      base = 'https://github.com/' + repo + '/issues/' + number;
    const offset = Number(args.find((a) => a.startsWith('after='))?.slice(6) || 0);
    const at = '2026-01-02T05:30:00Z';
    const events = Array.from({ length: number === 10476 ? f.events : 2 }, (_, i) => ({
      __typename: 'IssueComment',
      id: 'C' + i,
      url: base + '#issuecomment-' + (i + 1),
      body: i === 0 ? f.body : i % 2 ? 'More details' : 'Steps to reproduce',
      createdAt: at,
      updatedAt: i === 0 && f.edited ? '2026-01-03T05:30:00Z' : at,
      viewerDidAuthor: i % 2 === 1 || i === 26,
      authorAssociation: i === 4 ? 'COLLABORATOR' : 'NONE',
      author: { login: i % 2 || i === 26 ? 'demo' : 'guest', __typename: i === 2 ? 'Bot' : 'User' },
    }));
    if (number === 10476 && (f.closed || f.reopened))
      events.push({ __typename: 'ClosedEvent', id: 'close', createdAt: at });
    if (number === 10476 && f.reopened)
      events.push({ __typename: 'ReopenedEvent', id: 'again', createdAt: at });
    const nodes = events.slice(offset, offset + 10);
    if (f.duplicate) nodes.push(nodes[0]);
    const node = {
      __typename: 'Issue',
      id,
      number,
      stateReason: f.closed && number === 10476 ? 'COMPLETED' : null,
      closedByPullRequestsReferences: { totalCount: 0, nodes: [] },
      title: 'Sample ' + number,
      state: f.closed && number === 10476 ? 'CLOSED' : 'OPEN',
      updatedAt: at,
      viewerDidAuthor: true,
      repository: { nameWithOwner: repo, visibility: 'PUBLIC' },
      timelineItems: {
        totalCount: events.length,
        pageInfo: { hasNextPage: offset + 10 < events.length, endCursor: String(offset + 10) },
        nodes,
      },
    };
    return { data: { viewer, node }, ...f.override?.(node, offset) };
  };
  return f;
}
