import { createContext } from "react";

// What a message row can do: react now, more actions as they are added. The
// value is null where actions make no sense, such as in search results.
export const MsgActionsContext = createContext(null);
