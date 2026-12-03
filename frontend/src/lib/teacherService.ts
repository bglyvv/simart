/**
 * TEACHER SERVICE — teacher accounts in the Go identity service
 * --------------------------------------------------------------
 * Teacher login and own password change, plus the admin's teacher
 * management (create, deactivate/reactivate, reset password). Teachers have
 * no public signup: the admin creates them. Errors are Azerbaijani.
 */
import { fetchOrOffline } from './net';

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL;

async function request<T>(path: string, init?: RequestInit & { token?: string }): Promise<T> {
  if (!API_BASE_URL) throw new Error('VITE_API_BASE_URL is not set — see frontend/.env.development.');
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (init?.token) headers.Authorization = `Bearer ${init.token}`;
  const response = await fetchOrOffline(new URL(path, API_BASE_URL), { ...init, headers });
  if (!response.ok) {
    const problem = (await response.json().catch(() => null)) as { error?: string } | null;
    if (problem?.error) throw new Error(problem.error);
    if (response.status === 404) throw new Error('Müəllim tapılmadı.');
    if (response.status === 403) throw new Error('Bu əməliyyata icazəniz yoxdur.');
    throw new Error('Əməliyyat uğursuz oldu.');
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

export interface Teacher {
  teacherId: string;
  fullName: string;
  email: string;
  createdAt: string;
  deactivatedAt?: string;
}

export const loginTeacher = (email: string, password: string) =>
  request<TeacherAccount>('/api/teachers/login', { method: 'POST', body: JSON.stringify({ email, password }) });

export const changeTeacherPassword = (currentPassword: string, newPassword: string, token: string) =>
  request<void>('/api/teachers/me/password', {
    method: 'POST',
    token,
    body: JSON.stringify({ currentPassword, newPassword }),
  });

// admin
export const listTeachers = (token: string, deactivated = false) =>
  request<Teacher[]>(`/api/admin/teachers${deactivated ? '?deactivated=true' : ''}`, { token });
export const createTeacher = (input: { fullName: string; email: string; password: string }, token: string) =>
  request<Teacher>('/api/admin/teachers', { method: 'POST', token, body: JSON.stringify(input) });
export const deactivateTeacher = (id: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/deactivate`, { method: 'POST', token });
export const reactivateTeacher = (id: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/reactivate`, { method: 'POST', token });
export const resetTeacherPassword = (id: string, password: string, token: string) =>
  request<void>(`/api/admin/teachers/${id}/password`, { method: 'POST', token, body: JSON.stringify({ password }) });
