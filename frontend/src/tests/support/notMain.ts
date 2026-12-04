// Co-admins R5: on the run screens everyone but the main admin gets the teacher's view.
export const NOT_MAIN = [
  ['a teacher', { is_admin: false, is_main_admin: false }],
  ['a co-admin who teaches the run', { is_admin: true, is_main_admin: false }],
] as const;
