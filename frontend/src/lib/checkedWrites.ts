// Overwrite protection P3: the writes the server checks. Each sends the number the person was shown.
import { api } from './api';
import { withBase } from './changeMarks';
import type { ItemEcho } from './itemBody';
import type {
  AuthoringOption, AuthoringQuestion, OptionCreateBody, OptionUpdateBody, QuestionUpdateBody,
} from './quizAuthoring';

export const saveItem = (id: number, body: Record<string, unknown>, base: number) =>
  api.patch<ItemEcho>(`/api/items/${id}`, body, withBase(base));
export const deleteItem = (id: number, base: number) =>
  api.delete(`/api/items/${id}`, withBase(base));

export const renameBlock = (id: number, title: string, base: number) =>
  api.patch(`/api/blocks/${id}`, { title }, withBase(base));
export const deleteBlock = (id: number, base: number) =>
  api.delete(`/api/blocks/${id}`, withBase(base));

export const renameSequence = (id: number, title: string, base: number) =>
  api.patch(`/api/sequences/${id}`, { title }, withBase(base));
export const deleteSequence = (id: number, base: number) =>
  api.delete(`/api/sequences/${id}`, withBase(base));

export const saveSettings = (vid: number, body: Record<string, unknown>, base: number) =>
  api.patch(`/api/versions/${vid}`, body, withBase(base));
export const publishVersion = (vid: number, base: number) =>
  api.post(`/api/versions/${vid}/publish`, undefined, withBase(base));
export const deleteVersion = (vid: number, base: number) =>
  api.delete(`/api/versions/${vid}`, withBase(base));

export const updateQuestion = (qid: number, body: QuestionUpdateBody, base: number) =>
  api.patch<AuthoringQuestion>(`/api/questions/${qid}`, body, withBase(base));
export const deleteQuestion = (qid: number, base: number) =>
  api.delete(`/api/questions/${qid}`, withBase(base));
export const createOption = (qid: number, body: OptionCreateBody, base: number) =>
  api.post<AuthoringOption>(`/api/questions/${qid}/options`, body, withBase(base));
export const updateOption = (oid: number, body: OptionUpdateBody, base: number) =>
  api.patch<AuthoringOption>(`/api/options/${oid}`, body, withBase(base));
export const deleteOption = (oid: number, base: number) =>
  api.delete(`/api/options/${oid}`, withBase(base));
