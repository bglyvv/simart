import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface TeacherProfile {
  teacherId: string;
  name: string;
  email: string;
  /** Send as `Authorization: Bearer {token}` (see examService/teacherService). */
  token: string;
}

interface TeacherState {
  teacher: TeacherProfile | null;
  authedAsTeacher: boolean;
  setTeacher: (teacher: TeacherProfile) => void;
  logoutTeacher: () => void;
}

/** A fourth persona next to family, admin and partner, with its own store,
 *  same split as usePartnerStore: state only, the login call lives in
 *  TeacherLoginPage. Teachers sign up (admin approves) or the admin creates
 *  them. */
export const useTeacherStore = create<TeacherState>()(
  persist(
    (set) => ({
      teacher: null,
      authedAsTeacher: false,
      setTeacher: (teacher) => set({ teacher, authedAsTeacher: true }),
      logoutTeacher: () => set({ teacher: null, authedAsTeacher: false }),
    }),
    { name: 'simart-teacher-state', version: 1 },
  ),
);
