import type { Api } from '@shared/api'
import type { AppContext } from '../core/context'
import {
  closePlazaItem,
  commentOnPlaza,
  decideObjection,
  deletePlazaComment,
  editPlazaItem,
  followPlazaAfterRefresh,
  listPlaza,
  objectOnPlaza,
  plazaDetail,
  publishToPlaza,
  pullFromPlaza
} from '../core/plaza'
import { onRefreshDone } from '../core/refresh'

export function createPlazaApi(ctx: AppContext): Api['plaza'] {
  // 每次刷新之后：和作业广场连着的作业跟着那边改
  onRefreshDone(ctx, () => void followPlazaAfterRefresh(ctx))
  return {
    list: (opts) => listPlaza(ctx, opts ?? {}),
    detail: (number, opts) => plazaDetail(ctx, number, opts ?? {}),
    publish: (manualId, opts) => publishToPlaza(ctx, manualId, opts),
    pull: (number) => pullFromPlaza(ctx, number),
    comment: (number, text) => commentOnPlaza(ctx, number, text),
    deleteComment: (number, commentId) => deletePlazaComment(ctx, number, commentId),
    object: (number, input) => objectOnPlaza(ctx, number, input),
    decide: (number, objection, approve, seen) => decideObjection(ctx, number, objection, approve, seen),
    edit: (number, fields) => editPlazaItem(ctx, number, fields),
    close: (number) => closePlazaItem(ctx, number)
  }
}
