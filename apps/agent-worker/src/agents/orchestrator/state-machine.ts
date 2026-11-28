import { InvestigationState, InvestigationStateError, StateTransition } from './types';

/**
 * Allowed forward transitions. `FAILED` is reachable from every non-terminal
 * state; `COMPLETED` and `FAILED` are terminal.
 */
export const ALLOWED_STATE_TRANSITIONS: Record<
  InvestigationState,
  readonly InvestigationState[]
> = {
  PLANNING: ['GATHERING_EVIDENCE', 'FAILED'],
  GATHERING_EVIDENCE: ['SYNTHESIZING', 'FAILED'],
  SYNTHESIZING: ['COMPLETED', 'FAILED'],
  COMPLETED: [],
  FAILED: [],
};

export class InvestigationStateMachine {
  private currentState: InvestigationState | null = null;
  private readonly transitions: StateTransition[] = [];

  constructor(private readonly now: () => Date = () => new Date()) {}

  get state(): InvestigationState | null {
    return this.currentState;
  }

  get isTerminal(): boolean {
    return this.currentState === 'COMPLETED' || this.currentState === 'FAILED';
  }

  transition(to: InvestigationState): StateTransition {
    const from = this.currentState;
    if (from !== null) {
      const allowed = ALLOWED_STATE_TRANSITIONS[from];
      if (!allowed.includes(to)) {
        throw new InvestigationStateError(
          `Illegal investigation transition ${from} -> ${to}`,
        );
      }
    } else if (to !== 'PLANNING') {
      throw new InvestigationStateError(
        `Investigation must start in PLANNING, received ${to}`,
      );
    }

    const transition: StateTransition = {
      from,
      to,
      at: this.now().toISOString(),
    };
    this.currentState = to;
    this.transitions.push(transition);
    return transition;
  }

  getTransitions(): readonly StateTransition[] {
    return [...this.transitions];
  }
}
