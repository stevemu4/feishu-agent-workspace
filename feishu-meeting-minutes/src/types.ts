export interface SourceRef {
  kind: 'docx' | 'wiki' | 'minutes' | 'sheets';
  token: string;
  url: string;
  sheetId?: string;
}
export interface Segment {
  id: string;
  text: string;
  heading: string[];
  mentions: { id: string; name: string }[];
}
export interface Source {
  ref: SourceRef;
  title: string;
  segments: Segment[];
  /** Sheets only: detected header labels by column letter. Kept outside segments so fingerprints do not change. */
  columns?: Record<string, string>;
  /** Sheets only: 1-based row number of the detected header row. */
  headerRow?: number;
}
export interface Member {
  id: string;
  name: string;
}
export interface Evidence {
  segmentId: string;
  quote: string;
}
export interface PersonClaim {
  name: string;
  id?: string;
  evidence: Evidence;
}
export interface ActionClaim {
  project: string;
  task: string;
  evidence: Evidence;
  assignment: 'explicit' | 'absent' | 'uncertain';
  owners: PersonClaim[];
  weekly?: {
    project: string;
    evidence: Evidence;
    period: string;
    periodEvidence?: Evidence;
    unique: boolean;
    owners: PersonClaim[];
  };
  deadline?: { text: string; evidence: Evidence };
  uncertainty: string[];
}
export interface Extraction {
  briefs?: import('./brief.ts').BriefClaim[];
  operatorReview?: Source & { layout?: { project: string; section: 'projects' | 'other' | 'next' }[] };
  meetingDate?: { value: string; evidence: Evidence };
  conclusions: { project: string; text: string; evidence: Evidence }[];
  actions: ActionClaim[];
}
export interface ResolvedAction {
  project: string;
  task: string;
  owners: Member[];
  ownerLabel: string;
  deadline: string;
  concerns: string[];
  evidence: string;
}
export interface Report {
  briefs?: import('./brief.ts').ResolvedBrief[];
  title: string;
  meetingDate?: string;
  conclusions: { project: string; text: string }[];
  actions: ResolvedAction[];
  sourceUrl: string;
  weeklyUrl: string;
}
export interface Card {
  [key: string]: unknown;
}
export interface Binding {
  weekly: SourceRef;
  operators: string[];
  revision: number;
  updatedAt: number;
}
export interface Part {
  uuid: string;
  marker: string;
  card: Card;
  msgType?: 'interactive' | 'text';
  state: 'ready' | 'sending' | 'uncertain' | 'sent';
  startedAt?: number;
  messageId?: string;
  checks?: number;
  nextCheckAt?: number;
}
export interface Job {
  followups?: import('./followup.ts').Followup[];
  id: string;
  chatId: string;
  actorId: string;
  messageId: string;
  ref: SourceRef;
  key: string;
  sourceChatId?: string;
  deliveryChatId?: string;
  privateReply?: boolean;
  weekly: SourceRef;
  bindingRevision: number;
  updated: boolean;
  createdAt: number;
  completedAt?: number;
  nextAt: number;
  review?: {at:number; eventId:string; received:boolean};
  deliveryRejected?: boolean;
  resolvedAt?: number;
  status: 'queued' | 'processing' | 'waiting' | 'ready' | 'sending' | 'uncertain' | 'sent' | 'failed';
  error?: string;
  outcome?: 'report' | 'error' | 'notice';
  parts: Part[];
}
export type InboxEntry = import('./links.ts').Incoming & { privateReply?: boolean };
export interface State {
  version: 1;
  bindings: Record<string, Binding>;
  jobs: Record<string, Job>;
  events: Record<string, number>;
  inbox?: Record<string, InboxEntry>;
}
export class AgentError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AgentError';
    this.code = code;
  }
}
export interface Gateway {
  resolve(ref: SourceRef): Promise<SourceRef>;
  read(ref: SourceRef): Promise<Source>;
  members(chatId: string): Promise<Member[]>;
  send(chatId: string, card: Card, uuid: string, msgType?: 'interactive' | 'text'): Promise<string>;
  findSent(chatId: string, marker: string, since: number): Promise<string | undefined>;
}
