import type { EnvironmentId } from "@t3tools/contracts";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import { T, useGT, Var } from "gt-react";
import { useEffect, useId, useState } from "react";
import { create } from "zustand";

import { useAtomCommand } from "../state/use-atom-command";
import { vcsEnvironment } from "../state/vcs";
import {
  type ExistingBranchTarget,
  isValidNewBranchName,
  resolveExistingBranchTarget,
} from "./BranchToolbar.logic";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Spinner } from "./ui/spinner";

interface NewWorktreeRequest {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly projectCwd: string;
  readonly baseBranch: string | null;
}

export type NewWorktreeChoice =
  | { readonly kind: "new"; readonly branch: string | null }
  | { readonly kind: "existing"; readonly branch: string; readonly target: ExistingBranchTarget };

type Pending = NewWorktreeRequest & {
  readonly resolve: (choice: NewWorktreeChoice | null) => void;
};

function describeExistingBranch(
  branch: string,
  target: ExistingBranchTarget,
  gt: ReturnType<typeof useGT>,
) {
  switch (target.kind) {
    case "branch":
      return gt`Branch ${{ branch }} already exists.`;
    case "remote":
      return gt`Branch ${{ branch }} already exists as ${{ remoteRef: target.remoteRef }}.`;
    case "worktree":
      return gt`Branch ${{ branch }} is already open in a worktree.`;
    case "project-folder":
      return gt`Branch ${{ branch }} is checked out in the project folder.`;
  }
}

const usePendingRequest = create<{ pending: Pending | null }>(() => ({ pending: null }));

/** Resolves with what the user chose, or null when cancelled. A null name generates one. */
export function requestNewWorktreeName(request: NewWorktreeRequest) {
  usePendingRequest.getState().pending?.resolve(null);
  return new Promise<NewWorktreeChoice | null>((resolve) =>
    usePendingRequest.setState({ pending: { ...request, resolve } }),
  );
}

function finish(choice: NewWorktreeChoice | null) {
  const pending = usePendingRequest.getState().pending;
  usePendingRequest.setState({ pending: null });
  pending?.resolve(choice);
}

export function NewWorktreeDialogHost() {
  const pending = usePendingRequest((state) => state.pending);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves a pending request promise when the host unmounts
  useEffect(() => () => finish(null), []);
  return pending ? <NewWorktreeDialog key={pending.cwd} pending={pending} /> : null;
}

function NewWorktreeDialog({ pending }: { pending: Pending }) {
  const id = useId();
  const gt = useGT();
  const readRefs = useAtomCommand(vcsEnvironment.readRefs, { reportFailure: false });
  const [value, setValue] = useState("");
  const [isInvalidName, setIsInvalidName] = useState(false);
  const [existing, setExisting] = useState<ExistingBranchTarget | null>(null);
  const [isChecking, setIsChecking] = useState(false);
  const branch = sanitizeNewRefName(value);

  const submit = async () => {
    if (existing !== null) {
      finish({ kind: "existing", branch, target: existing });
      return;
    }
    if (branch === "") {
      finish({ kind: "new", branch: null });
      return;
    }
    if (!isValidNewBranchName(branch)) {
      setIsInvalidName(true);
      return;
    }
    setIsChecking(true);
    const refs = await readRefs({
      environmentId: pending.environmentId,
      input: { cwd: pending.cwd, query: branch, limit: 100 },
    });
    setIsChecking(false);
    // A failed check falls through: the server still rejects a duplicate on send.
    const target =
      refs._tag === "Success"
        ? resolveExistingBranchTarget({
            refs: refs.value.refs,
            branch,
            projectCwd: pending.projectCwd,
          })
        : null;
    if (target !== null) {
      setExisting(target);
      return;
    }
    finish({ kind: "new", branch });
  };

  const opensExistingCheckout =
    existing?.kind === "worktree" || existing?.kind === "project-folder";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finish(null);
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>New worktree</T>
            </DialogTitle>
            <DialogDescription>
              {pending.baseBranch === null ? (
                <T>
                  Starts from the project's default branch. It is created when you send the first
                  message.
                </T>
              ) : (
                <T>
                  Starts from <Var>{pending.baseBranch}</Var>. It is created when you send the first
                  message.
                </T>
              )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-2">
              <Label htmlFor={id}>
                <T>Branch and worktree name</T>
              </Label>
              <Input
                id={id}
                autoFocus
                value={value}
                placeholder={gt`Leave empty to name it from the first message`}
                aria-invalid={isInvalidName || undefined}
                onChange={(event) => {
                  setValue(event.target.value);
                  setIsInvalidName(false);
                  setExisting(null);
                }}
              />
              {isInvalidName ? (
                <p className="text-xs text-destructive-foreground">
                  <T>Git does not allow this name.</T>
                </p>
              ) : null}
              {existing === null ? null : (
                <p className="text-xs text-muted-foreground">
                  {describeExistingBranch(branch, existing, gt)}
                </p>
              )}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => finish(null)}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={isChecking}>
              {isChecking ? <Spinner size="sm" /> : null}
              {existing === null ? (
                <T>Continue</T>
              ) : opensExistingCheckout ? (
                <T>New chat there</T>
              ) : (
                <T>Open in a worktree</T>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
