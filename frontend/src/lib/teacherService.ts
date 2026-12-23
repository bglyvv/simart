/**
 * TEACHER SERVICE — teacher accounts in the Go identity service
 * --------------------------------------------------------------
 * Teacher signup (public, waits for the admin's approval), login and own
 * password change, plus the admin's teacher management (approve/reject
 * signups, create, deactivate/reactivate, reset password). Errors are
 * Azerbaijani; `TeacherApiError` carries the status and the server's `code`.
 */
import { sessionFetchOrOffline } from './adminSession';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

/** A failed call: `status` is the HTTP status, `code` the server's machine
 *  code when it sent one (`pending_approval`, `rejected`, `email_taken`). */
export class TeacherApiError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'TeacherApiError';
    this.status = status;
    this.code = code;
  }
}

async function request<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const response = await sessionFetchOrOffline(new URL(path, API_BASE_URL), { ...init, headers });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string; code?: string } | null;
    const status = response.status;
    if (problem?.error) throw new TeacherApiError(problem.error, status, problem.code);
    if (status === 404) throw new TeacherApiError('Müəllim tapılmadı.', status);
    if (status === 403) throw new TeacherApiError('Bu əməliyyata icazəniz yoxdur.', status);
    if (status === 429) throw new TeacherApiError('Çox cəhd edildi. Bir az sonra yenidən yoxlayın.', status);
    throw new TeacherApiError('Əməliyyat uğursuz oldu.', status);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export interface TeacherAccount {
  teacherId: string;
  fullName: string;
  email: string;
  token: string;
}

export type TeacherStatus = 'pending' | 'active' | 'rejected';

export interface Teacher {
  teacherId: string;
  fullName: string;
  email: string;
  school?: string | null;
  status: TeacherStatus;
  /** The signup (or admin-create) date. */
  createdAt: string;
  reviewedAt?: string | null;
  deactivatedAt?: string;
}

/** Public signup. The account waits for the admin's approval: no token. */
export const signupTeacher = (input: { fullName: string; email: string; password: string; school?: string | null }) =>
  request<{ status: 'pending' }>('/api/teachers/signup', { method: 'POST', body: JSON.stringify(input) });

export const loginTeacher = (email: string, password: string) =>
  request<TeacherAccount>('/api/teachers/login', { method: 'POST', body: JSON.stringify({ email, password }) });

export const changeTeacherPassword = (currentPassword: string, newPassword: string, token: string) =>
  request<void>('/api/teachers/me/password', {
    method: 'POST',
    token,
    body: JSON.stringify({ currentPassword, newPassword }),
  });

// admin
export const listTeachers = (token: string, deactivated = false, status?: TeacherStatus) => {
  const q = new URLSearchParams();
  if (deactivated) q.set('deactivated', 'true');
  if (status) q.set('status', status);
  const qs = q.toString();
  return request<Teacher[]>(`/api/admin/teachers${qs ? `?${qs}` : ''}`, { token });
};
export const approveTeacher = (id: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/approve`, { method: 'POST', token });
export const rejectTeacher = (id: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/reject`, { method: 'POST', token });
export const createTeacher = (input: { fullName: string; email: string; password: string }, token: string) =>
  request<Teacher>('/api/admin/teachers', { method: 'POST', token, body: JSON.stringify(input) });
export const deactivateTeacher = (id: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/deactivate`, { method: 'POST', token });
export const reactivateTeacher = (id: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/reactivate`, { method: 'POST', token });
export const resetTeacherPassword = (id: string, password: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/password`, { method: 'POST', token, body: JSON.stringify({ password }) });
