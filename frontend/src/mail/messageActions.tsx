import { MailWarning, RotateCcw, ShieldCheck, Trash, Trash2 } from 'lucide-react';
import type { ReactNode } from 'react';
import copy from '../data/mail.json';
import type { FolderSlug } from '../lib/mailService';
import { moveMessages, restoreMessages } from './mailboxStore';

export type ActionKey = 'spam' | 'notSpam' | 'trash' | 'restore' | 'delete';

/** What can be done with messages in each folder. Drafts skip the trash: a
 *  draft restored from there couldn't be told apart from a received letter. */
export const FOLDER_ACTIONS: Record<FolderSlug, ActionKey[]> = {
  inbox: ['spam', 'trash'],
  sent: ['trash'],
  drafts: ['delete'],
  spam: ['notSpam', 'trash', 'delete'],
  trash: ['restore', 'delete'],
};

export const ACTION_ICONS: Record<ActionKey, ReactNode> = {
  spam: <MailWarning size={18} aria-hidden />,
  notSpam: <ShieldCheck size={18} aria-hidden />,
  trash: <Trash2 size={18} aria-hidden />,
  restore: <RotateCcw size={18} aria-hidden />,
  delete: <Trash size={18} aria-hidden />,
};

/** Runs every action except `delete`, which needs a confirmation first. */
export function runMove(action: Exclude<ActionKey, 'delete'>, folder: FolderSlug, uidValidity: number, uids: number[]) {
  if (action === 'restore') return void restoreMessages(uidValidity, uids);
  const to = action === 'spam' ? 'spam' : action === 'trash' ? 'trash' : 'inbox';
  void moveMessages(folder, uidValidity, uids, to, copy.done[to]);
}
