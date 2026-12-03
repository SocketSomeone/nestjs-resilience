import { defer, Observable, switchMap } from 'rxjs';

import { ResilienceStatesManager } from '../resilience.states-manager.js';
import { ThrottlerException } from '../exceptions/index.js';
import { ThrottleOptions } from '../interfaces/index.js';
import { BaseCommand } from '../commands/index.js';
import { Strategy } from './base.strategy.js';

export class ThrottleStrategy extends Strategy<ThrottleOptions> {
	private static readonly DEFAULT_OPTIONS: ThrottleOptions = {
		ttl: 1000,
		limit: 10
	};

	public constructor(options?: ThrottleOptions) {
		super({ ...ThrottleStrategy.DEFAULT_OPTIONS, ...options });

		if (this.options.ttl <= 0) {
			throw new RangeError('TTL must be greater than 0, got: ' + this.options.ttl);
		}

		if (this.options.limit <= 0) {
			throw new RangeError('Limit must be greater than 0, got: ' + this.options.limit);
		}
	}

	public process<T>(observable: Observable<T>, command: BaseCommand): Observable<T> {
		const key = [this.name, command].join('/');

		return defer(() =>
			ResilienceStatesManager.getInstance().update<number[]>(key, (records = []) => {
				const now = Date.now();
				const recent = records.filter(record => record >= now - this.options.ttl);

				if (recent.length >= this.options.limit) {
					throw new ThrottlerException();
				}

				return [...recent, now];
			})
		).pipe(switchMap(() => observable));
	}
}
