import { defer, finalize, Observable, share, tap } from 'rxjs';

import { DedupeOptions } from '../interfaces/index.js';
import { BaseCommand } from '../commands/index.js';
import { Strategy } from './base.strategy.js';

export class DedupeStrategy extends Strategy<DedupeOptions> {
	private static readonly DEFAULT_OPTIONS: DedupeOptions = {
		keyFn: (args: any[], command: BaseCommand) =>
			[DedupeStrategy.name, command, JSON.stringify(args)].join('/')
	};

	private readonly activeCommands = new Map<string, Observable<any>>();

	public constructor(options?: DedupeOptions) {
		super({ ...DedupeStrategy.DEFAULT_OPTIONS, ...options });
	}

	public process<T>(
		observable: Observable<T>,
		command: BaseCommand,
		...args: any[]
	): Observable<T> {
		const key = this.options.keyFn!(args, command);

		return defer(() => {
			const active = this.activeCommands.get(key);

			if (active) {
				return active;
			}

			const release = () => {
				if (this.activeCommands.get(key) === shared) {
					this.activeCommands.delete(key);
				}
			};

			const shared: Observable<T> = observable.pipe(
				// Release before notifying, so that late callers start a new execution
				tap({ next: release, error: release, complete: release }),
				// Covers unsubscription, e.g. by the timeout strategy
				finalize(release),
				share()
			);

			this.activeCommands.set(key, shared);

			return shared;
		});
	}
}
