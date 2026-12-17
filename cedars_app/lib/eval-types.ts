/** Shapes the /api/eval/* routes return. Shared by routes and components. */

import type { DeliverableState, ResultIssue, ResultRow } from '@/lib/eval';

export type Dot = { k: string; s: DeliverableState; d: string | null };

export type StudyListRow = {
  id: string;
  name: string;
  admin: string | null;
  admins: string[];
  firm: string | null;
  contract: string | null;
  status: string;
  statusInferred: boolean;
  sectors: string[];
  tech: string[];
  rtypes: string[];
  pys: number[];
  first: string | null;
  last: string | null;
  nDeliverables: number;
  nOpen: number;
  nComments: number;
  nextClose: string | null;
  dots: Dot[];
  source: 'PDA' | 'APP';
};

export type OpenWindow = {
  studyId: string;
  studyName: string;
  deliverableId: string;
  kind: string;
  title: string;
  posted: string | null;
  close: string;
  closeSource: string | null;
  nComments: number;
};

export type StudyList = {
  today: string;
  studies: StudyListRow[];
  open: OpenWindow[];
  files: { listed: number; onStage: number };
};

export type Deliverable = {
  id: string;
  studyId: string;
  pdaId: number | null;
  kind: string;
  title: string;
  workProduct: string | null;
  status: string;
  state: DeliverableState;
  postedAt: string | null;
  draftAt: string | null;
  finalAt: string | null;
  due: string | null;
  commentClose: string | null;
  closeSource: string | null;
  closeText: string | null;
  postingParty: string | null;
  summary: string | null;
  pdaLink: string | null;
  calmac: string | null;
  nComments: number;
  nFiles: number;
  source: string;
};

export type StoredResult = ResultRow & { setId: string; resultId: string; published: string | null };

export type StudyDetail = StudyListRow & {
  lead: string | null;
  budget: number | null;
  start: string | null;
  end: string | null;
  segments: string[];
  measures: string[];
  details: string | null;
  cycles: string | null;
  calmac: string | null;
  grouping: string | null;
  createdBy: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  deliverables: Deliverable[];
  results: StoredResult[];
};

export type FileRow = {
  id: string;
  role: string;
  name: string;
  size: number | null;
  available: boolean;
  note: string | null;
  source: string;
  uploadedAt: string | null;
  uploadedBy: string | null;
  commentId: string | null;
};

export type CommentRow = {
  id: string;
  author: string;
  authorInferred: boolean;
  org: string | null;
  role: string | null;
  onBehalf: string | null;
  section: string | null;
  subject: string | null;
  type: string | null;
  body: string | null;
  attachmentName: string | null;
  attachmentFileId: string | null;
  response: string | null;
  responseBy: string | null;
  responseDate: string | null;
  submittedAt: string | null;
  editedAt: string | null;
  mine: boolean;
  source: string;
};

export type DeliverableDetail = {
  today: string;
  me: string;
  study: { id: string; name: string; admin: string | null };
  deliverable: Deliverable;
  files: FileRow[];
  comments: CommentRow[];
};

export type ResultSet = { id: string; seq: number; at: string; by: string; note: string | null; file: string | null; rows: number; added: number };

export type ResultTotals = {
  exp: number;
  expEv: number;
  tsb: number;
  tsbEv: number; // claimed TSB that has a result
  evTsb: number;
  nk: number;
  evNk: number;
  nt: number;
  evNt: number;
  ceb: number;
  evCeb: number;
  trcCost: number;
};

export type ResultGroup = {
  k: string;
  label: string;
  exp: number;
  expEv: number;
  tsb: number;
  tsbEv: number;
  evTsb: number;
  nk: number;
  evNk: number;
  nt: number;
  evNt: number;
  evaluated: boolean;
};

export type ResultsSummary = {
  year: string;
  pa: string;
  by: string;
  years: number[];
  sets: ResultSet[];
  inEffect: StoredResult[];
  totals: ResultTotals;
  groups: ResultGroup[];
  moreGroups: number;
  studies: Record<string, string>;
  baseBuiltAt: string | null;
};

export type ResultsUpload = {
  file: string;
  rows: number;
  issues: ResultIssue[];
  ok: boolean;
  preview: ResultRow[];
  next: { rows: number; replaced: number; added: number; kept: number };
  set?: string;
  error?: string;
};

export type EvalSummary = {
  today: string;
  studies: number;
  active: number;
  open: OpenWindow[];
  results: number;
  latestSet: ResultSet | null;
  rr: { year: number; claimed: number; evaluated: number } | null;
  points: { year: number; label: string; v: number; study: string }[];
};

export type ProgramEval = { pa: string; id: string; tsb: number; evTsb: number; ceb: number; evCeb: number; trcCost: number; evaluated: boolean };
