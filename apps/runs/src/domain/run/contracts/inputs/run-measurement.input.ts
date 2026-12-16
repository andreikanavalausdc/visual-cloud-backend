export interface RecordAttemptObservationInput {
  processingMs?: number;
  actualCpuMicroseconds?: number;
  peakMemoryBytes?: number;
  billedMs?: number;
}

export interface CloseWorkerObservationWindowInput {
  stateMachineArn: string;
  selectionProfileId: string;
  startsAt: Date;
  endsAt: Date;
  provisionedWorkerMs: number;
}
