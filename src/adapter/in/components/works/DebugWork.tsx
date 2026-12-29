import { type ReactNode, useId } from "react"
import { CopyFactsList } from "@/adapter/in/components/CopyFactsList"
import { Loading } from "@/adapter/in/components/Loading"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import { SuggestedInput } from "@/adapter/in/components/SuggestedInput"
import type { DebugWork as Work } from "@/adapter/in/hooks/useDebugWork"
import { Button } from "@/adapter/in/ui/button"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import { Disclosure } from "@/adapter/in/ui/disclosure"
import { Input } from "@/adapter/in/ui/input"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import {
  DEBUG_PROFILES,
  type DebugProfile,
  type VolumeMount,
} from "@/domain/debug-profile"

const PROFILES: Record<DebugProfile, string> = {
  general: "general: can trace processes",
  baseline: "baseline: no extra permissions",
  restricted: "restricted: fewest permissions",
  netadmin: "netadmin: can change the network",
  sysadmin: "sysadmin: privileged, full access to the node",
}

function Check({
  id: given,
  label,
  checked,
  disabled = false,
  onChange,
  children,
}: {
  // Passed only when moving focus from outside
  id?: string
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
  children?: ReactNode
}) {
  const own = useId()
  const id = given ?? own
  return (
    <div className="flex items-start gap-2">
      <Checkbox
        id={id}
        className="mt-1"
        aria-describedby={children ? `${id}-hint` : undefined}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <div className="min-w-0">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        {children && (
          <div
            id={`${id}-hint`}
            className="text-xs wrap-anywhere text-muted-foreground"
          >
            {children}
          </div>
        )}
      </div>
    </div>
  )
}

const mountText = ({ name, mountPath, readOnly }: VolumeMount) =>
  `${mountPath} (${name}${readOnly ? ", read-only" : ""})`

// The Debug work screen. Shows the permissions added and the content of the copy before starting.
export function DebugWork({
  work,
  denied,
}: {
  work: Work
  // Why it is known that permission is missing. It differs between adding a container and creating
  // a copy. null if none.
  // remove is for deleting the copy.
  denied: {
    container: string | null
    copy: string | null
    remove: string | null
  }
}) {
  const id = useId()
  const { copying, copy, mounts, skippedMounts } = work
  const blocked = work.blocked ?? (copying ? denied.copy : denied.container)
  return (
    <form
      className="max-w-2xl space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        work.onStart()
      }}
    >
      <div className="space-y-1">
        <p className="font-medium wrap-anywhere">{work.question}</p>
        <p className="wrap-anywhere">
          {copying
            ? `The copy ${work.copyName} runs the same image with the same permissions. Only ${work.container} waits instead of starting its command. The original pod does not change.`
            : `The new container can see the processes of ${work.container}. It cannot be removed: it stays in the pod until the pod is recreated.`}
        </p>
      </div>
      {!copying && denied.container && !denied.copy && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="wrap-anywhere">
            {denied.container} You can debug a copy of the pod instead.
          </p>
          <Button
            variant="outline"
            size="xs"
            onClick={() => {
              work.onMoreChange(true)
              work.onCopyingChange(true)
              // It disappears when pressed, so move to the field for choosing the same thing
              setTimeout(() => document.getElementById(`${id}-copy`)?.focus())
            }}
          >
            Debug a copy
          </Button>
        </div>
      )}
      <fieldset disabled={copying} className="space-y-4">
        <SuggestedInput
          id={`${id}-image`}
          label="Image"
          placeholder={work.defaultImage}
          value={work.image}
          suggestions={work.images}
          onChange={work.onImageChange}
        />
        <div className="space-y-1">
          <label htmlFor={`${id}-profile`} className="font-medium">
            Profile
          </label>
          <NativeSelect
            id={`${id}-profile`}
            className="w-full"
            value={work.profile}
            onChange={(event) =>
              work.onProfileChange(event.currentTarget.value as DebugProfile)
            }
          >
            {DEBUG_PROFILES.map((profile) => (
              <NativeSelectOption key={profile} value={profile}>
                {PROFILES[profile]}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </fieldset>
      {!copying && (
        <div>
          <h4 className="font-medium">securityContext of the new container</h4>
          {work.securityContext ? (
            <pre className="overflow-x-auto rounded-md border px-3 py-2 font-mono text-xs">
              {JSON.stringify(work.securityContext, null, 2)}
            </pre>
          ) : (
            <p className="text-muted-foreground">
              None. The settings of the pod apply.
            </p>
          )}
          {work.mayRunAsRoot && (
            <p className="pt-2">
              An image that runs as root does not start with this profile. Set a
              user ID under More options.
            </p>
          )}
        </div>
      )}
      <p
        role="status"
        className={`wrap-anywhere ${work.notice.warning ? "text-warning" : "text-muted-foreground"}`}
      >
        {work.notice.text}
      </p>
      <Disclosure
        open={work.more}
        onOpenChange={work.onMoreChange}
        // The content of the copy is always shown before creating it, so it cannot be closed
        aria-disabled={copying || undefined}
        className="aria-disabled:text-muted-foreground"
      >
        More options
      </Disclosure>
      {work.more && (
        <div className="space-y-4 pl-4">
          <div className="space-y-1">
            <label htmlFor={`${id}-user`} className="font-medium">
              User ID
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={`${id}-user`}
                className="w-40"
                inputMode="numeric"
                placeholder="From the image"
                value={work.userId}
                disabled={copying}
                autoComplete="off"
                aria-invalid={work.userIdError !== "" || undefined}
                aria-describedby={`${id}-user-hint`}
                onChange={(event) =>
                  work.onUserIdChange(event.currentTarget.value)
                }
              />
              {work.definedUser !== null && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={copying}
                  onClick={() => work.onUserIdChange(String(work.definedUser))}
                >
                  Use {work.definedUser}
                </Button>
              )}
            </div>
            <p
              id={`${id}-user-hint`}
              className={`text-xs wrap-anywhere ${work.userIdError ? "text-destructive" : "text-muted-foreground"}`}
            >
              {work.userIdError ||
                (work.definedUser === null
                  ? `The pod does not set a user ID for ${work.container}, so it runs as the user of its image.`
                  : `${work.definedUser} is the user of ${work.container}. Its files are often readable only by the same user.`)}
            </p>
          </div>
          <Check
            label="Mount volumes"
            checked={work.mountVolumes && !copying}
            disabled={copying || mounts.length === 0}
            onChange={work.onMountVolumesChange}
          >
            {mounts.length > 0 ? (
              <p>
                Mounts the volumes of {work.container} at the same paths:{" "}
                {mounts.map(mountText).join(", ")}. What you write there changes
                the data of the pod.
              </p>
            ) : (
              <p>{work.container} has no volume that can be mounted.</p>
            )}
            {skippedMounts.length > 0 && (
              <p>
                Not mounted, because a debug container cannot use subPath:{" "}
                {skippedMounts.map(mountText).join(", ")}.
              </p>
            )}
          </Check>
          <Check
            id={`${id}-copy`}
            label="Debug a copy"
            checked={copying}
            onChange={work.onCopyingChange}
          >
            <p>
              Creates a new pod from this one and waits instead of starting{" "}
              {work.container}. Use it when the container exits right after it
              starts
              {work.running ? "." : `; ${work.container} is not running now.`}{" "}
              The image must have a shell.
            </p>
          </Check>
          {copying && (
            <div className="space-y-3 border-l pl-4">
              {copy.initContainers.length > 0 && (
                <Check
                  label="Run the init containers"
                  checked={work.keepInit}
                  onChange={work.onKeepInitChange}
                >
                  <p>
                    {copy.initContainers.join(", ")}. They run again in the
                    copy, for example a database migration.
                  </p>
                </Check>
              )}
              <CopyFactsList facts={copy.facts} />
              <p>
                {denied.remove
                  ? `${denied.remove} The copy stays in the cluster until someone else deletes it.`
                  : "The copy is deleted when you close the cluster tab or quit the app, unless you choose to keep it. It is not deleted if you make the tab read-only."}
              </p>
            </div>
          )}
        </div>
      )}
      {work.error && (
        <p role="alert" className="wrap-anywhere text-destructive">
          {work.error}
        </p>
      )}
      {work.creating && (
        <p>
          <Loading label="Creating the copy…" />
        </p>
      )}
      {/* Shown above, it would cover More options for choosing a copy */}
      <ReadOnlyHint readOnly={work.readOnly} blocked={blocked} side="bottom">
        <Button
          type="submit"
          size="sm"
          disabled={work.readOnly || blocked !== null}
          focusableWhenDisabled
        >
          {copying ? "Create and connect" : "Add and connect"}
        </Button>
      </ReadOnlyHint>
    </form>
  )
}
