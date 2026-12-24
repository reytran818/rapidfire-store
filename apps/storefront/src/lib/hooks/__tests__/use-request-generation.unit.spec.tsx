/** @jest-environment jsdom */
import React, { act } from "react"
import { createRoot } from "react-dom/client"
import { useRequestGeneration } from "../use-request-generation"

it("invalidates both result paths on a newer request, dependency change and unmount, including StrictMode replay", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const root = createRoot(document.createElement("div"))
  let requests!: ReturnType<typeof useRequestGeneration>
  function Consumer({ id }: { id: string }) {
    requests = useRequestGeneration([id])
    return null
  }
  act(() =>
    root.render(
      <React.StrictMode>
        <Consumer id="first" />
      </React.StrictMode>,
    ),
  )
  const old = requests.begin()
  const next = requests.begin()
  expect(old()).toBe(false)
  expect(next()).toBe(true)
  act(() =>
    root.render(
      <React.StrictMode>
        <Consumer id="second" />
      </React.StrictMode>,
    ),
  )
  expect(next()).toBe(false)
  const last = requests.begin()
  expect(last()).toBe(true)
  act(() => root.unmount())
  expect(last()).toBe(false)
  const late = requests.begin()
  expect(late()).toBe(false)
  const deactivate = requests.activate()
  try {
    expect(late()).toBe(false)
  } finally {
    deactivate()
  }
})

it("keeps form replies scoped to the current target", async () => {
  const { useCurrentActionState } = await import("../use-current-action-state")
  let resolve!: (value: string) => void
  const action = jest.fn(
    () =>
      new Promise<string>((done) => {
        resolve = done
      }),
  )
  const root = createRoot(document.createElement("div"))
  let dispatch!: (payload: string) => void
  let value: string | null = null
  function Form({ id }: { id: string }) {
    const [state, submit] = useCurrentActionState(action, "idle", [id])
    value = state
    dispatch = submit
    return null
  }
  act(() => root.render(<Form id="old" />))
  act(() => {
    dispatch("payload")
  })
  act(() => root.render(<Form id="new" />))
  await act(async () => {
    resolve("obsolete")
  })
  expect(value).toBe("idle")
  act(() => root.unmount())
})

it("keeps unrelated request channels current while replacing an older request in one channel", () => {
  const root = createRoot(document.createElement("div"))
  let requests!: ReturnType<typeof useRequestGeneration>
  function Consumer() {
    requests = useRequestGeneration()
    return null
  }
  act(() => root.render(<Consumer />))
  const first = requests.begin("first")
  const second = requests.begin("second")
  expect(first()).toBe(true)
  expect(second()).toBe(true)
  const replacement = requests.begin("first")
  expect(first()).toBe(false)
  expect(second()).toBe(true)
  expect(replacement()).toBe(true)
  requests.invalidate()
  expect(second()).toBe(false)
  act(() => root.unmount())
})

it("keeps the native form pending until its guarded action settles", async () => {
  const { useCurrentActionState } = await import("../use-current-action-state")
  const { useFormStatus } = await import("react-dom")
  let resolve!: (value: string) => void
  const host = document.createElement("div")
  document.body.append(host)
  const root = createRoot(host)
  function Submit() {
    const { pending } = useFormStatus()
    return <button disabled={pending}>{pending ? "Saving" : "Save"}</button>
  }
  function Form() {
    const [state, submit] = useCurrentActionState(
      (_state: string, _payload: FormData) =>
        new Promise<string>((done) => {
          resolve = done
        }),
      "idle",
    )
    return (
      <form action={submit}>
        <Submit />
        <p>{state}</p>
      </form>
    )
  }
  act(() => root.render(<Form />))
  act(() => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }))
  })
  expect(host.querySelector("button")!.disabled).toBe(true)
  await act(async () => {
    resolve("saved")
  })
  expect(host.querySelector("button")!.disabled).toBe(false)
  expect(host.querySelector("p")!.textContent).toBe("saved")
  act(() => root.unmount())
  host.remove()
})

it("still executes queued mutations while ignoring their superseded replies", async () => {
  const { useCurrentActionState } = await import("../use-current-action-state")
  const releases: (() => void)[] = []
  const payloads: string[] = []
  let submit!: (payload: string) => void
  const root = createRoot(document.createElement("div"))
  function Form() {
    const [, dispatch] = useCurrentActionState(
      async (_state: string, payload: string) => {
        payloads.push(payload)
        await new Promise<void>((resolve) => {
          releases.push(resolve)
        })
        return payload
      },
      "idle",
    )
    submit = dispatch
    return null
  }
  act(() => root.render(<Form />))
  act(() => {
    submit("first")
    submit("second")
    submit("third")
  })
  await act(async () => {
    releases.shift()!()
  })
  try {
    expect(payloads).toEqual(["first", "second"])
  } finally {
    while (releases.length)
      await act(async () => {
        releases.shift()!()
      })
    act(() => root.unmount())
  }
})
