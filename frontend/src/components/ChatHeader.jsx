import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";

export function ChatHeader(props) {
  const T = useTheme();
  const { onSaved, onSearch, isMobile, setSidebarOpen, setShowLeftSidebar, showLeftSidebar, activeChanName, isStatusChan, activeNetObj, activeTopic, isConnected, setShowUsersMobile, setShowUsers, showUsersMobile, showUsers, activeMembers, networkOrder } = props;
return (
    <>
        {/* Header */}
        <div className="kc-header" style={{padding:"10px 18px",borderBottom:`1px solid ${T.borderFaint}`,background:T.bgSide,
          display:"flex",alignItems:"center",gap:12,flexShrink:0,minHeight:46}}>

          {isMobile&&(
            <button onClick={()=>setSidebarOpen(true)}
              style={{background:"transparent",border:"none",color:T.textDim,
                fontSize:21,cursor:"pointer",padding:"2px 6px",lineHeight:1,flexShrink:0}}>
              ☰
            </button>
          )}
          {!isMobile&&(
            <button onClick={()=>setShowLeftSidebar(s=>!s)}
              style={{background:showLeftSidebar?T.accentBg3:"transparent",border:`1px solid ${T.borderFaint}`,
                borderRadius:4,color:T.textDim,fontSize:16,cursor:"pointer",
                padding:"2px 8px",lineHeight:1,flexShrink:0}}>
              ☰
            </button>
          )}

          {activeChanName?(
            <>
              <span style={{...MONO,fontSize:16,fontWeight:700,color:T.textBright,flexShrink:0}}>
                {isStatusChan?`⚡ ${activeNetObj?.name||"server"}`:activeChanName.startsWith("#")?`#${activeChanName.replace(/^#/,"")}`:activeChanName}
              </span>
              {activeTopic&&!isStatusChan&&(
                <span style={{fontSize:14,color:T.textFaint,flex:1,overflow:"hidden",
                  textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{activeTopic}</span>
              )}
              <div style={{display:"flex",gap:6,marginLeft:"auto",flexShrink:0,alignItems:"center"}}>
                <button onClick={onSearch} title="Search (Ctrl+Shift+F)" aria-label="Search"
                  style={{...MONO,background:"transparent",border:`1px solid ${T.borderFaint}`,borderRadius:4,
                    padding:"3px 9px",fontSize:13,color:T.textDim,cursor:"pointer"}}>
                  🔍{!isMobile&&" Search"}
                </button>
                <button onClick={onSaved} title="Saved items and reminders" aria-label="Saved"
                  style={{...MONO,background:"transparent",border:`1px solid ${T.borderFaint}`,borderRadius:4,
                    padding:"3px 9px",fontSize:13,color:T.textDim,cursor:"pointer"}}>
                  🔖{!isMobile&&" Saved"}
                </button>
                {isConnected&&(
                  <span style={{...MONO,fontSize:12,color:T.green,background:T.greenBg,
                    border:`1px solid ${T.greenBorder}`,borderRadius:4,padding:"2px 7px"}}>
                    ● {activeNetObj?.name}
                  </span>
                )}
                {!isStatusChan&&(
                  <button onClick={()=>isMobile?setShowUsersMobile(s=>!s):setShowUsers(s=>!s)}
                    style={{...MONO,background:(isMobile?showUsersMobile:showUsers)?T.accentBg3:"transparent",
                      border:`1px solid ${T.borderFaint}`,borderRadius:4,padding:"3px 9px",
                      fontSize:13,color:T.accent,cursor:"pointer"}}>
                    {Object.keys(activeMembers).length} users
                  </button>
                )}
              </div>
            </>
          ):(
            <span style={{...MONO,fontSize:14,color:T.textFaint}}>
              {networkOrder.length===0?"Add a network to get started":"Select a channel or /join #channel"}
            </span>
          )}
        </div>
    </>
  );
}
