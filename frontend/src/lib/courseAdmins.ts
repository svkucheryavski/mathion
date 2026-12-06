// A course's main admin and co-admins (co-admins R5): the three calls of the Course admins dialog.
import { api } from './api';

export type CourseAdminPerson = {
  id: number;
  email: string;
  full_name: string | null;
  is_disabled: boolean;
  has_signed_in: boolean;
};
export type CourseAdmins = {
  main: CourseAdminPerson | null; co_admins: CourseAdminPerson[]; max_co_admins: number;
  /** Set by an add only: whether the new co-admin's email went out. */
  email_result?: 'queued' | 'email_off' | 'disabled' | null;
};

export const listCourseAdmins = (courseId: number) => api.get<CourseAdmins>(`/api/courses/${courseId}/admins`);
export const addCoAdmin = (courseId: number, email: string) =>
  api.post<CourseAdmins>(`/api/courses/${courseId}/co-admins`, { email });
export const removeCoAdmin = (courseId: number, userId: number) =>
  api.delete(`/api/courses/${courseId}/co-admins/${userId}`);

/** The name, or the address when the account has no name yet. */
export const personName = (p: CourseAdminPerson): string => p.full_name ?? p.email;

/** "Anna Berg · anna@uni.dk", or the address alone; " · not signed in yet" when they never signed in. */
export function personLine(p: CourseAdminPerson): string {
  const who = p.full_name ? `${p.full_name} · ${p.email}` : p.email;
  return p.has_signed_in ? who : `${who} · not signed in yet`;
}
