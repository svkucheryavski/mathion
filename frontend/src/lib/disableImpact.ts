// The disable confirm's text: the students who lose access (April design §2), and what teachers keep.
export interface DisableImpact {
  students: number;
  runs: number;
  ended_runs: number;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function disableWarning(id: number, x: DisableImpact): string {
  // Two sentences: a student removed from a roster still counts, so not "students of its runs".
  const runs = x.runs === 0 ? ''
    : x.students > 0 && x.ended_runs === x.runs ? ` Its ${count(x.runs, 'run')} ${x.runs === 1 ? 'has' : 'have'} ended.`
    : ` It has ${count(x.runs, 'run')}.`;
  const them = x.runs === 1 ? 'it' : 'them';
  const teachers = x.runs === 0 ? '' : ` Teachers can still read ${them} but can no longer grade or change ${them}.`;
  if (x.students === 0) return `No students use version ${id}.${runs}${teachers} Disable it?`;
  return `This will suspend access for ${count(x.students, 'student')}.${runs}${teachers} Disable version ${id}?`;
}
