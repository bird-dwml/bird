/* ===== 密碼門：改走 /api/submit {auth_login} 換 HMAC session token ===== */
(function(){
  var KEY="handdrawn-auth-token";
  var LEGACY_KEY="handdrawn-auth";
  var gate=document.getElementById("pwGate"),form=document.getElementById("pwForm"),
      input=document.getElementById("pwInput"),err=document.getElementById("pwErr"),
      submitBtn=form.querySelector('button[type="submit"]');
  function unlock(token){window.__wbAuth=token;gate.hidden=true;}
  window.__wbLock=function(){
    try{localStorage.removeItem(KEY);localStorage.removeItem(LEGACY_KEY);}catch(e){}
    window.__wbAuth="";gate.hidden=false;input.value="";err.textContent="";
    setTimeout(function(){input.focus()},50);
  };
  try{
    localStorage.removeItem(LEGACY_KEY);
    var saved=JSON.parse(localStorage.getItem(KEY)||"null");
    if(saved&&typeof saved.token==="string"&&Number(saved.exp)>Date.now()){
      unlock(saved.token);
    }
  }catch(e){}
  if(!gate.hidden)setTimeout(function(){input.focus()},50);
  document.getElementById("lockBtn").addEventListener("click",window.__wbLock);
  form.addEventListener("submit",async function(e){
    e.preventDefault();
    var pw=input.value;
    if(!pw){err.textContent="請輸入密碼";return;}
    if(submitBtn)submitBtn.disabled=true;
    err.textContent="";
    try{
      var r=await fetch("/api/submit",{
        method:"POST",
        headers:{"Content-Type":"application/json"},
        body:JSON.stringify({auth_login:{password:pw}})
      });
      var data=await r.json().catch(function(){return {};});
      if(r.ok&&data.token){
        try{localStorage.setItem(KEY,JSON.stringify({token:data.token,exp:data.exp}));}catch(e2){}
        err.textContent="";unlock(data.token);
      }else{
        err.textContent=data.error||(r.status>=500?"驗證伺服器異常（HTTP "+r.status+"），請稍後再試":"密碼錯誤，請再試一次");
        form.classList.remove("shake");void form.offsetWidth;form.classList.add("shake");
        input.select();
      }
    }catch(netErr){
      err.textContent="無法連線至驗證伺服器（/api/submit）";
    }finally{
      if(submitBtn)submitBtn.disabled=false;
    }
  });
})();
