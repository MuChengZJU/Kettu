import { beforeEach, describe, expect, it } from 'vitest'
import {
  addComment,
  AUTO_COLLAPSE_COMMENTS_THRESHOLD,
  commentsOf,
  nextCommentsExpanded,
  removeComments,
  useReplyCommentsStore,
  type ReplyComment,
} from './reply-comments'

function makeComment(id: string, start: number): ReplyComment {
  return {
    id,
    entryId: 'entry-1',
    passage: `passage-${id}`,
    comment: `comment-${id}`,
    start,
    end: start + 5,
  }
}

describe('reply-comments auto-collapse state', () => {
  beforeEach(() => {
    useReplyCommentsStore.setState({ bySession: {}, hovered: null })
  })

  it('keeps <= 3 expanded, auto-collapses on crossing > 3, and preserves manual expand across further adds', () => {
    expect(AUTO_COLLAPSE_COMMENTS_THRESHOLD).toBe(3)

    // 0..3 stay expanded.
    expect(nextCommentsExpanded(0, 0, true)).toBe(true)
    expect(nextCommentsExpanded(0, 1, true)).toBe(true)
    expect(nextCommentsExpanded(1, 3, true)).toBe(true)

    // Crossing 3 -> 4 (or initial mount with > 3 restored comments) auto-collapses.
    expect(nextCommentsExpanded(3, 4, true)).toBe(false)
    expect(nextCommentsExpanded(0, 5, true)).toBe(false)

    // While staying > 3, manual expand/collapse is preserved.
    expect(nextCommentsExpanded(4, 5, true)).toBe(true)
    expect(nextCommentsExpanded(4, 5, false)).toBe(false)

    // Dropping back to <= 3 restores expanded, then crossing 3 -> 4 collapses again.
    expect(nextCommentsExpanded(4, 3, false)).toBe(true)
    expect(nextCommentsExpanded(3, 4, true)).toBe(false)
  })

  it('keeps all pending comment drafts in commentsOf even when > 3 would render collapsed', () => {
    const sid = 'session-collapse-test'
    addComment(sid, makeComment('c1', 0))
    addComment(sid, makeComment('c2', 10))
    addComment(sid, makeComment('c3', 20))
    addComment(sid, makeComment('c4', 30))

    expect(commentsOf(sid).map((c) => c.id)).toEqual(['c1', 'c2', 'c3', 'c4'])

    removeComments(sid, ['c4'])
    expect(commentsOf(sid).map((c) => c.id)).toEqual(['c1', 'c2', 'c3'])
  })
})
