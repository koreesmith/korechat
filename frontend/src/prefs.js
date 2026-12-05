import { createContext, useContext } from "react";

// Message text size: the setting stores a name, the message area reads pixels.
export const MSG_SIZES = { small: 14, medium: 16, large: 18 };
export const MsgSizeCtx = createContext(MSG_SIZES.medium);
export const useMsgSize = () => useContext(MsgSizeCtx);
