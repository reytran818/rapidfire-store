import { createContext, useContext } from "react"

/** An ordinary context, for the tests that play React's hooks themselves (`jest.mock("react", ...)`). */
export const createLiveContext = <T>(outside: T) => {
  const Context = createContext(outside)
  return [Context.Provider, () => useContext(Context)] as const
}
