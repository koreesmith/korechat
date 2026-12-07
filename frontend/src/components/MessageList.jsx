import { DaySeparator, MembershipGroup, MsgRow } from "./Messages.jsx";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";
import { firstUnreadIndex } from "../unread.js";

export function MessageList(props) {
  const T = useTheme();
  const { unreadCursor, highlightId, loadingOlder, reachedStart, msgsRef, activeMsgs, activeChanName, isStatusChan, loadingChans, activeMsgKey, currentNick, setMsgNickMenu, activeNet, onMediaLoad, bottomRef } = props;
return (
    <>
          <div ref={msgsRef} data-testid="timeline" className="kc-vscroll" style={{flex:1,overflowY:"auto",padding:"8px 0"}}>
            {activeMsgs.length===0&&activeChanName&&(
              <div style={{...MONO,padding:"32px 58px",color:T.textFaint,fontSize:14}}>
                {isStatusChan?"Waiting for server messages…":
                 loadingChans[activeMsgKey]?"Loading history…":
                 `No messages yet in ${activeChanName}`}
              </div>
            )}
            {loadingOlder&&(
              <div style={{...MONO,padding:"10px 0",textAlign:"center",color:T.textFaint,fontSize:13}}>
                Loading older messages…
              </div>
            )}
            {!loadingOlder&&reachedStart&&activeMsgs.length>0&&(
              <div style={{...MONO,padding:"14px 0 6px",textAlign:"center",color:T.textFaint,fontSize:13}}>
                This is the start of the saved history
              </div>
            )}
            {(()=>{
              // Inject day separator markers between messages that span midnight.
              const msgsWithDays=[];
              let lastDay="";
              const firstUnread=unreadCursor?activeMsgs[firstUnreadIndex(activeMsgs,unreadCursor,currentNick)]:null;
              for (const m of activeMsgs) {
                if (m.time) {
                  const d=new Date(m.time);
                  const day=d.toLocaleDateString(undefined,{weekday:"long",month:"long",day:"numeric",year:"numeric"});
                  if (day!==lastDay) {
                    msgsWithDays.push({type:"__daysep__",text:day,time:m.time});
                    lastDay=day;
                  }
                }
                if (firstUnread&&m===firstUnread) msgsWithDays.push({type:"__newsep__"});
                msgsWithDays.push(m);
              }

              // Group consecutive membership events (join/part/quit/kick) into collapsible blocks.
              // All other messages render normally via MsgRow.
              const rows=[];
              let i=0;
              const msgs=msgsWithDays;
              while(i<msgs.length){
                const msg=msgs[i];
                if(msg.type==="__newsep__"){
                  rows.push(
                    <div key="newsep" id="kc-unread-divider" style={{display:"flex",alignItems:"center",gap:10,margin:"10px 0 4px",color:T.red||"#f66"}}>
                      <div style={{flex:1,height:1,background:T.red||"#f66",opacity:0.6}}/>
                      <span style={{...MONO,fontSize:11,fontWeight:700,letterSpacing:"0.08em"}}>NEW</span>
                    </div>
                  );
                  i++;
                } else if(msg.type==="__daysep__"){
                  rows.push(
                    <DaySeparator key={`day-${msg.time}`} label={msg.text}/>
                  );
                  i++;
                } else if(msg.type==="system"&&msg.subtype==="membership"){
                  // Collect run of consecutive membership events (skip day seps)
                  const group=[msg];
                  let j=i+1;
                  while(j<msgs.length&&
                    msgs[j].type==="system"&&
                    msgs[j].subtype==="membership"){
                    group.push(msgs[j]);
                    j++;
                  }
                  rows.push(<MembershipGroup key={`mg-${i}`} msgs={group}/>);
                  i=j;
                } else {
                  const prev=i>0?msgs[i-1]:null;
                  rows.push(
                    <MsgRow key={msg.id||i} msg={msg} prev={prev} myNick={currentNick} highlight={!!highlightId&&msg.id===highlightId} netId={activeNet}
                      onNickClick={(nick,e)=>{if(nick!==currentNick)setMsgNickMenu({x:e.clientX,y:e.clientY,netId:activeNet,nick});}}
                      onImgLoad={onMediaLoad}/>
                  );
                  i++;
                }
              }
              return rows;
            })()}
            <div ref={bottomRef}/>
          </div>
    </>
  );
}
