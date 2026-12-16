import { EmailParams, EmailTemplate } from '@notification/notification';
import { SendOptions } from './pgboss';

export interface Queue {
  send<T = object>(name: string, data?: T, options?: SendOptions): Promise<string | null>;
  work<T = object>(
    name: string,
    options: QueueOptions,
    handler: (job: QueueJob<T>[]) => Promise<unknown>,
  ): Promise<string>;
}

export interface QueueJob<TData = object> {
  id: string;
  name: string;
  data: TData;
  retryLimit?: number;
  retryCount?: number;
  signal?: AbortSignal;
  sourceId?: string | null;
  expireInSeconds?: number;
  startedOn?: Date;
}

export enum QueueName {
  antivirus_scan = 'antivirus_scan',
  process_file = 'process_file',
  cleanup_depot_upload = 'cleanup_depot_upload',
  email = 'email',
  send_to_sftp = 'send_to_sftp',
  controle_metier = 'controle_metier',
  controle_sandre_upload = 'controle_sandre_upload',
  controle_sandre_poll = 'controle_sandre_poll',
  process_after_masa_webhook = 'process_after_masa_webhook',
  diffusion_rapport = 'diffusion_rapport',
  start_export_xml = 'start_export_xml',
  poll_export_xml = 'poll_export_xml',
  finalize_export_xml_failure = 'finalize_export_xml_failure',
  cleanup_export_xml = 'cleanup_export_xml',
}

export interface QueueOptions {
  batchSize: number;
  includeMetadata?: boolean;
}

export const QueueGateway = Symbol('QUEUE');
export const PGBOSS = Symbol('PGBOSS');
export const QUEUE_PREFIX = Symbol('QUEUE_PREFIX');

export function resolveQueueName(name: string, prefix?: string): string {
  return prefix ? `${prefix}__${name}` : name;
}

export interface EmailJobData {
  params: EmailParams;
  template: EmailTemplate;
}

export enum RapportDestinataire {
  DEPOSANT = 'DEPOSANT',
  AGENCE_EAU = 'AGENCE_EAU',
}

export interface DiffusionRapportJobData {
  depotId: string;
  masaId?: string;
  destinataires: RapportDestinataire[];
}
