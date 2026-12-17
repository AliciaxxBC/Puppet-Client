// ==UserScript==
// @name         Lucy DOM
// @namespace    https://github.com/AliciaxxBC/Lucy-s-Sub-Addon
// @description  Lucy controller interface and V3 room transport.
// @version      1.30.0
// @include      /^https:\/\/(?:[a-z0-9-]+\.)*(?:bondageprojects\.elementfx\.com|bondage-europe\.com|bondageeurope\.com|bondageprojects\.com|bondage-asia\.com)(?:\/.*)?$/
// @exclude      *://*/changelog.html*
// @run-at       document-end
// @inject-into  page
// @author       AliciaxxBC
// @noframes
// @grant        none
// @homepageURL  https://github.com/AliciaxxBC/Lucy-s-Sub-Addon
// @downloadURL  https://raw.githubusercontent.com/AliciaxxBC/Lucy-s-Sub-Addon/main/DOM/Loader/Lucy-DOM.user.js
// @updateURL    https://raw.githubusercontent.com/AliciaxxBC/Lucy-s-Sub-Addon/main/DOM/Loader/Lucy-DOM.user.js
// ==/UserScript==


(() => {
  "use strict";
  const ROOT=window;
  const PREFIX="[Lucy DOM Loader]";
  const REPOSITORY="AliciaxxBC/Lucy-s-Sub-Addon";
  const API_URL="https://api.github.com/repos/"+REPOSITORY+"/git/ref/heads/main";
  const RAW_BASE="https://raw.githubusercontent.com/"+REPOSITORY;
  const BOOTSTRAP_KEY="__LUCY_DOM_REMOTE_LOADER_130__";
  const SOURCES=[
  {
    "path": "DOM/Core/DOM-Core.js"
  },
  {
    "path": "Shared/BC-V3-Transport.js"
  },
  {
    "path": "DOM/Features/DOM-Features.js"
  },
  {
    "path": "DOM/Features/Control-Panel.js"
  },
  {
    "path": "DOM/Features/Controls/Luck.js"
  },
  {
    "path": "DOM/Features/Controls/Sedate.js"
  },
  {
    "path": "DOM/Features/Controls/Blindness.js"
  },
  {
    "path": "DOM/Features/Controls/Type.js"
  },
  {
    "path": "DOM/Features/Controls/Words.js"
  },
  {
    "path": "DOM/Features/Controls/Text-Overlay.js"
  }
];
  const MIN_SOURCE_LENGTH=500;
  if(ROOT[BOOTSTRAP_KEY]){
    console.info(PREFIX,"Loader already started on this page; skipping duplicate execution.");
    return;
  }
  const state={status:"downloading",commit:null,executed:0,startedAt:Date.now()};
  ROOT[BOOTSTRAP_KEY]=state;
  const log=(...args)=>console.info(PREFIX,...args);
  const warn=(...args)=>console.warn(PREFIX,...args);
  const fail=(...args)=>console.error(PREFIX,...args);

  function waitForDocument(){
    if(document.head||document.documentElement)return Promise.resolve();
    return new Promise(resolve=>document.addEventListener("DOMContentLoaded",resolve,{once:true}));
  }

  async function resolveMainCommit(){
    try{
      const response=await fetch(API_URL+"?lucyFresh="+Date.now(),{
        method:"GET",cache:"no-store",credentials:"omit",mode:"cors",
        headers:{Accept:"application/vnd.github+json"}
      });
      if(!response.ok)throw new Error("GitHub ref lookup returned HTTP "+response.status+".");
      const data=await response.json();
      const sha=data&&data.object&&data.object.sha;
      if(typeof sha!=="string"||!/^[0-9a-f]{40}$/i.test(sha))throw new Error("GitHub main ref response did not contain a commit SHA.");
      log("Resolved main to",sha+".");
      return sha;
    }catch(error){
      warn("Could not resolve a pinned main commit; falling back to cache-busted main URLs.",error);
      return "main";
    }
  }

  async function downloadSources(){
    const ref=await resolveMainCommit();
    const stamp=Date.now().toString(36);
    const sources=await Promise.all(SOURCES.map(async(entry,index)=>{
      const url=RAW_BASE+"/"+ref+"/"+entry.path+"?lucyFresh="+stamp+"-"+index;
      log("Downloading",entry.path);
      const response=await fetch(url,{method:"GET",cache:"no-store",credentials:"omit",mode:"cors"});
      if(!response.ok)throw new Error(entry.path+" download failed with HTTP "+response.status+".");
      const source=await response.text();
      const trimmed=source.trimStart().toLowerCase();
      if(source.length<MIN_SOURCE_LENGTH)throw new Error(entry.path+" is unexpectedly small ("+source.length+" characters).");
      if(trimmed.startsWith("<!doctype html")||trimmed.startsWith("<html"))throw new Error(entry.path+" returned HTML instead of JavaScript.");
      if(!source.includes("(() =>"))throw new Error(entry.path+" did not contain the expected IIFE module wrapper.");
      return {path:entry.path,url,source};
    }));
    return {ref,sources};
  }

  function findNonce(){
    const candidate=document.querySelector("script[nonce]");
    return candidate?(candidate.nonce||candidate.getAttribute("nonce")||""):"";
  }

  function makeSourceErrorListener(file,setError){
    return event=>{
      const filename=String(event&&event.filename||"");
      if(filename.includes(file.path)||(file.url&&filename.includes(file.url.split("?")[0]))){
        setError(String(event.message||"The source raised a page error."));
      }
    };
  }

  async function executeInline(file,nonce){
    let blocked=false,runtimeError="";
    const onViolation=event=>{
      const directive=String(event.effectiveDirective||"");
      if(event.blockedURI==="inline"&&directive.startsWith("script-src"))blocked=true;
    };
    const onError=makeSourceErrorListener(file,message=>{runtimeError=message;});
    document.addEventListener("securitypolicyviolation",onViolation,true);
    ROOT.addEventListener("error",onError,true);
    const script=document.createElement("script");
    script.async=false;
    script.nonce=nonce;
    script.textContent=file.source+"\n//# sourceURL="+file.url;
    try{
      (document.head||document.documentElement).appendChild(script);
      script.remove();
    }catch(error){
      runtimeError=error instanceof Error?error.message:String(error);
    }
    await new Promise(resolve=>setTimeout(resolve,25));
    document.removeEventListener("securitypolicyviolation",onViolation,true);
    ROOT.removeEventListener("error",onError,true);
    if(blocked)return false;
    if(runtimeError)throw new Error(file.path+" failed during inline execution: "+runtimeError);
    return true;
  }

  async function executeBlob(file){
    if(typeof Blob!=="function"||!ROOT.URL||typeof ROOT.URL.createObjectURL!=="function")return false;
    const blob=new Blob([file.source+"\n//# sourceURL="+file.url],{type:"text/javascript"});
    const blobUrl=ROOT.URL.createObjectURL(blob);
    return new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      let runtimeError="";
      const onError=makeSourceErrorListener(file,message=>{runtimeError=message;});
      ROOT.addEventListener("error",onError,true);
      script.async=false;
      script.src=blobUrl;
      script.onload=()=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        ROOT.URL.revokeObjectURL(blobUrl);
        if(runtimeError)reject(new Error(file.path+" failed during Blob execution: "+runtimeError));
        else resolve(true);
      };
      script.onerror=()=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        ROOT.URL.revokeObjectURL(blobUrl);
        resolve(false);
      };
      try{(document.head||document.documentElement).appendChild(script);}
      catch{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        ROOT.URL.revokeObjectURL(blobUrl);
        resolve(false);
      }
    });
  }

  async function executeExternal(file){
    return new Promise((resolve,reject)=>{
      const script=document.createElement("script");
      let runtimeError="";
      const onError=makeSourceErrorListener(file,message=>{runtimeError=message;});
      ROOT.addEventListener("error",onError,true);
      script.async=false;
      script.crossOrigin="anonymous";
      script.src=file.url;
      script.onload=()=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        if(runtimeError)reject(new Error(file.path+" failed during external execution: "+runtimeError));
        else resolve(true);
      };
      script.onerror=event=>{
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        reject(new Error(file.path+" could not execute from its external URL. The page CSP may block raw.githubusercontent.com; inspect script-src. "+String(event&&event.type||"script error")));
      };
      try{(document.head||document.documentElement).appendChild(script);}
      catch(error){
        ROOT.removeEventListener("error",onError,true);
        script.remove();
        reject(error);
      }
    });
  }

  async function executeSource(file,nonce){
    if(nonce){
      const inlineExecuted=await executeInline(file,nonce);
      if(inlineExecuted)return;
      warn("CSP rejected nonce-based inline execution for",file.path+"; trying allowed script sources.");
    }
    const blobExecuted=await executeBlob(file);
    if(blobExecuted)return;
    warn("Blob script execution was blocked or unavailable for",file.path+"; trying its cache-busted GitHub URL.");
    await executeExternal(file);
  }

  // This is the original client startup routine, retained intact and delayed
  // until the refreshed module list has loaded in dependency order.
  function startRuntime() {
    "use strict";
    
      const ROOT = window;
      const INSTANCE_KEY = "__LUCY_DOM_LOADER__";
    
      if (ROOT[INSTANCE_KEY]?.stop) {
        try {
          ROOT[INSTANCE_KEY].stop();
        } catch (error) {
          console.warn("[Lucy DOM] Previous instance cleanup failed:", error);
        }
      }
    
      let timer = null;
      let started = false;
    
      function gameIsReady() {
        const memberNumber = Number(ROOT.Player?.MemberNumber);
    
        return Number.isSafeInteger(memberNumber) &&
          memberNumber > 0 &&
          typeof ROOT.ServerSend === "function" &&
          typeof ROOT.ChatRoomMessage === "function" &&
          ROOT.LucyDOM &&
          ROOT.LucyDOMCore &&
          ROOT.LucyBCV3Transport &&
          ROOT.LucyModSDK?.api;
      }
    
      function start() {
        if (started || !gameIsReady()) return false;
    
        const controller = ROOT.LucyDOM;
    
        if (controller.getTransport()) {
          console.warn(
            "[Lucy DOM] A transport is already attached. Refusing to replace it."
          );
          return true;
        }
    
        const transport = ROOT.LucyBCV3Transport.create({
          role: "controller",
          localId: controller.id
        });
    
        try {
          controller.attachTransport(transport);
        } catch (error) {
          transport.close();
          throw error;
        }
    
        started = true;
    
        const instance = {
          controller,
          transport,
          stop() {
            if (ROOT[INSTANCE_KEY] !== instance) return;
    
            try {
              controller.stop();
            } finally {
              transport.close();
              delete ROOT[INSTANCE_KEY];
            }
          }
        };
    
        ROOT[INSTANCE_KEY] = instance;
        console.info("[Lucy DOM] Controller connected to the V3 room transport.");
        return true;
      }
    
      timer = setInterval(() => {
        try {
          if (start()) {
            clearInterval(timer);
            timer = null;
          }
        } catch (error) {
          clearInterval(timer);
          timer = null;
          console.error("[Lucy DOM] Startup failed:", error);
        }
      }, 500);
    
      if (start()) {
        clearInterval(timer);
        timer = null;
      }
  }

  async function start(){
    log("Loader matched",location.href);
    log("Waiting for the document before resolving main and downloading source files.");
    await waitForDocument();
    const result=await downloadSources();
    state.commit=result.ref;
    state.status="executing";
    log("All",result.sources.length,"source files downloaded and validated from",result.ref+".");
    const nonce=findNonce();
    if(nonce)log("A page CSP nonce was found; using nonce-authorised inline execution where permitted.");
    else log("No page CSP nonce found; using Blob or cache-busted external-script execution.");
    for(const file of result.sources){
      await executeSource(file,nonce);
      state.executed+=1;
      log("Loaded",file.path,"("+state.executed+"/"+result.sources.length+").");
    }
    startRuntime();
    state.status="ready";
    log("Client runtime startup routine invoked.");
  }

  start().catch(error=>{
    state.status="failed";
    state.error=String(error&&error.message||error);
    fail("Startup stopped; no further source files or runtime bootstrap will execute.",error);
  });
})();