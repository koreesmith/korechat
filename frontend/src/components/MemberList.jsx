import { Avatar } from "./Avatar.jsx";
import { useTheme } from "../theme.jsx";
import { MONO } from "../helpers.jsx";

export function MemberList(props) {
  const T = useTheme();
  const { isStatusChan, activeChanName, isMobile, showUsersMobile, showUsers, rightWidth, owners, admins, ops, halfop, voiced, normal, setUserMenu, activeNet } = props;
return (
    <>
          {!isStatusChan&&activeChanName&&(isMobile?showUsersMobile:showUsers)&&(
            <div style={isMobile?{
                position:"absolute",top:0,right:0,bottom:0,width:200,zIndex:50,
                background:T.bgSide,borderLeft:`1px solid ${T.borderFaint}`,
                overflowY:"auto",boxShadow:"-4px 0 12px #00000040"
              }:{
                width:rightWidth,flexShrink:0,borderLeft:`1px solid ${T.borderFaint}`,
                background:T.bgSide,overflowY:"auto"
              }}>
              {[
                ["Owners",   owners,  "#f7d07e"],
                ["Admins",   admins,  "#f7a07e"],
                ["Operators",ops,     T.amber||"#f7c07e"],
                ["Half-ops", halfop,  "#a0f77e"],
                ["Voiced",   voiced,  "#7eb8f7"],
                ["Members",  normal,  T.textFaint],
              ].map(([lbl, list, color]) =>
                list.length===0 ? null : (
                  <div key={lbl}>
                    <div style={{...MONO,padding:"9px 10px 4px",fontSize:11,
                      color:T.textDim,fontWeight:700,textTransform:"uppercase",letterSpacing:"0.08em"}}>
                      {lbl} — {list.length}
                    </div>
                    {list.map(([nick,pfx])=>(
                      <div key={nick} style={{display:"flex",alignItems:"center",gap:7,
                        padding:"4px 10px",borderRadius:3,margin:"1px 4px",cursor:"pointer"}}
                        onClick={e=>setUserMenu({nick,pfx,x:e.clientX,y:e.clientY,chan:activeChanName,netId:activeNet})}
                        onMouseEnter={e=>e.currentTarget.style.background=T.border}
                        onMouseLeave={e=>e.currentTarget.style.background="transparent"}>
                        <Avatar nick={nick} size={22} netId={activeNet}/>
                        <span style={{fontSize:14,color:T.textDim,flex:1,overflow:"hidden",
                          textOverflow:"ellipsis",whiteSpace:"nowrap"}}>{nick}</span>
                        {pfx&&<span style={{...MONO,fontSize:12,fontWeight:700,
                          color,opacity:0.85}}>{pfx}</span>}
                      </div>
                    ))}
                  </div>
                )
              )}
            </div>
          )}
    </>
  );
}
