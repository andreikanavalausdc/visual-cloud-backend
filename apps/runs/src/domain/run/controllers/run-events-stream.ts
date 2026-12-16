import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';

import type { OnModuleDestroy } from '@nestjs/common';
import { Injectable } from '@nestjs/common';
import type { Response } from 'express';

import { RequestError } from '../../../../../../libs/bootstrap/src/http';
import { AuthClient } from '../../../../../../libs/shared/src/modules/auth-client/services/auth-client.service';
import type { RunParams, SessionCredentials } from '../contracts/params/run.params';
import { runEventsBatchSize } from '../contracts/params/run.params';
import type { RunSnapshotRTO } from '../contracts/rto/run.rto';
import type { RunSnapshot } from '../contracts/run-snapshot.schema';
import { mapRunSnapshotToRTO } from '../helpers/map-run-snapshot-to-rto.helper';
import { RunsService } from '../services/runs.service';

const eventPollMilliseconds = 250;
const heartbeatMilliseconds = 5000;

async function writeRunEvent(
  response: Response,
  signal: AbortSignal,
  event?: { name: 'run_snapshot' | 'resync'; snapshot: RunSnapshotRTO },
): Promise<void> {
  signal.throwIfAborted();
  const frame = event
    ? `event: ${event.name}\nid: ${event.snapshot.revision}\ndata: ${JSON.stringify(event.snapshot)}\n\n`
    : ': heartbeat\n\n';
  if (!response.write(frame)) {
    await once(response, 'drain', { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
  }
}

@Injectable()
export class RunEventsStream implements OnModuleDestroy {
  private readonly shutdown = new AbortController();

  constructor(
    private readonly runs: RunsService,
    private readonly auth: AuthClient,
  ) {}

  onModuleDestroy(): void {
    this.shutdown.abort();
  }

  async send(
    response: Response,
    options: {
      headOnly: boolean;
      session: SessionCredentials;
      params: RunParams;
      snapshot: RunSnapshot;
      revision: number | undefined;
    },
  ): Promise<void> {
    const { headOnly, session, params, snapshot, revision } = options;
    if (response.destroyed) {
      return;
    }

    response.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    if (headOnly) {
      response.end();
      return;
    }
    const connection = new AbortController();
    response.once('close', () => connection.abort());
    const signal = AbortSignal.any([connection.signal, this.shutdown.signal]);
    response.flushHeaders();
    try {
      response.write('retry: 750\n\n');
      await this.streamEvents(response, signal, session, params, snapshot, revision);
    } catch (error) {
      // The response already contains SSE headers. Reconnect using the last delivered revision.
      if (!signal.aborted && !(error instanceof RequestError)) {
        response.destroy();
      }
    } finally {
      if (!response.destroyed) {
        response.end();
      }
    }
  }

  private async streamEvents(
    response: Response,
    signal: AbortSignal,
    session: SessionCredentials,
    params: RunParams,
    initial: RunSnapshot,
    cursor: number | undefined,
  ): Promise<void> {
    const initialRevision = initial.run.revision;
    let revision = cursor ?? initialRevision;
    if (cursor === undefined || cursor > initialRevision) {
      await writeRunEvent(response, signal, {
        name: cursor === undefined ? 'run_snapshot' : 'resync',
        snapshot: mapRunSnapshotToRTO(initial),
      });
      revision = initialRevision;
    }

    let nextHeartbeat = Date.now() + heartbeatMilliseconds;
    while (!signal.aborted) {
      const events = await this.runs.listSnapshotEvents({ ...params, afterRevision: revision });
      const needsResync =
        (events.length === 0 && revision < initialRevision) ||
        events.some((event, index) => event.run.revision !== revision + index + 1);
      if (needsResync || events.length > 0 || Date.now() >= nextHeartbeat) {
        // Check the session again before disclosing results on a long-lived connection.
        if ((await this.auth.getOwnerId(session.cookieName, session.token)) !== params.ownerId) {
          return;
        }
        if (needsResync) {
          const current = await this.runs.getSnapshot(params);
          await writeRunEvent(response, signal, { name: 'resync', snapshot: mapRunSnapshotToRTO(current) });
          revision = current.run.revision;
        } else if (events.length > 0) {
          for (const event of events) {
            await writeRunEvent(response, signal, { name: 'run_snapshot', snapshot: mapRunSnapshotToRTO(event) });
            revision = event.run.revision;
          }
        } else {
          await writeRunEvent(response, signal);
        }
        nextHeartbeat = Date.now() + heartbeatMilliseconds;
      }
      if (events.length < runEventsBatchSize) {
        await wait(eventPollMilliseconds, undefined, { signal });
      }
    }
  }
}
