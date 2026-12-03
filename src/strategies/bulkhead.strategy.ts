import { Observable } from 'rxjs';

import { BulkheadRejectedException } from '../exceptions/index.js';
import { BulkheadOptions } from '../interfaces/index.js';
import { Strategy } from './base.strategy.js';

export class BulkheadStrategy extends Strategy<BulkheadOptions> {
	private static readonly DEFAULT_OPTIONS: BulkheadOptions = {
		maxConcurrent: 1,
		maxQueue: 1
	};

	private active = 0;

	private queue: (() => void)[] = [];

	public get executionSlots(): number {
		return this.options.maxConcurrent - this.active;
	}

	public get queueSlots(): number {
		return this.options.maxQueue - this.queue.length;
	}

	public constructor(options?: BulkheadOptions) {
		super({ ...BulkheadStrategy.DEFAULT_OPTIONS, ...options });
	}

	public process<T>(observable: Observable<T>): Observable<T> {
		return new Observable(subscriber => {
			const run = () => {
				this.active++;
				observable.subscribe(subscriber);
				subscriber.add(() => {
					this.active--;
					this.dequeue();
				});
			};

			if (this.executionSlots > 0) {
				return run();
			}

			if (this.queueSlots > 0) {
				this.queue.push(run);
				subscriber.add(() => {
					this.queue = this.queue.filter(queued => queued !== run);
				});
				return;
			}

			subscriber.error(
				new BulkheadRejectedException(this.options.maxConcurrent, this.options.maxQueue)
			);
		});
	}

	private dequeue(): void {
		if (this.executionSlots > 0) {
			this.queue.shift()?.();
		}
	}
}
