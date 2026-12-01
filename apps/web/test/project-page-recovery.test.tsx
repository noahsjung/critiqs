// A failed page and Try again keep the chosen site; an older backend's mockups say the order they come in.
/* eslint-disable @typescript-eslint/no-explicit-any */
import {test,expect} from "bun:test";
import {act} from "react";
import {ConvexProvider} from "convex/react";
import {convexBackend} from "../src/backend.ts";
import {ProjectPage} from "../src/ui/ProjectPage.tsx";
import {fakeBackend,render,rerender} from "./render.tsx";
import {anchor} from "../../../packages/backend/test/harness.ts";
const features={sites:true,mockups:true,insights:true,project:{_id:"p",name:"Sample",isOwner:true,reviewUrl:null,tags:[]},projectSites:{p:[]}};
const backendFor=(client: any,features: any)=>{
 const backend=fakeBackend(features);
 const real=convexBackend(client,null,{siteUrl:"https://example.invalid",getToken:async()=>null},{siteLookup:false,...backend} as any);
 return {backend,real};
};
const click=async(el: any)=>{expect(el).toBeDefined(); await act(async()=>el.click());};
test("site choice survives a subscribed page error and retry",async()=>{
 let offline=false;
 const listeners=new Set<() => void>();
 const rows=Array.from({length:25},(_,i)=>({_id:String(i),anchor:{...anchor,evidence:{...anchor.evidence,url:i>=20?"https://qa.example/page":"https://shop.example/page"}},status:"open",tags:[],createdAt:100-i,lastMessageAt:100-i,messageCount:1,preview:{body:"Comment "+i,authorName:"Dana"}}));
 const results=[{page:rows.slice(0,20),isDone:false,continueCursor:"20"},{page:rows.slice(20),isDone:true,continueCursor:"25"}];
 const client={watchQuery(_ref: unknown,args: any){
  const index=args.paginationOpts.cursor===null?0:1;
  return {localQueryResult:()=>{if(index===1 && offline)throw new Error("Temporary read failure");return results[index]},onUpdate:(cb: () => void)=>{listeners.add(cb);return ()=>listeners.delete(cb)},journal:()=>undefined}
 }};
 const {backend,real}=backendFor(client,features);
 backend.useThreads=real.useThreads;
 const page=await render(<ConvexProvider client={client as any}><ProjectPage projectId="p"/></ConvexProvider>,{backend: backend as any});
 const section=()=>page.querySelector("section")!;
 const button=(label: string)=>[...section().querySelectorAll("button")].find(b=>b.textContent===label);
 await click(button("Show more"));
 await click(section().querySelector(".ds-select"));
 await click([...document.querySelectorAll('[role="menuitem"],[role="option"],.menu .menu-item')].find(item=>item.textContent.includes("qa.example")));
 const choice=()=>section().querySelector(".ds-select")?.textContent;
 expect(choice()).toContain("qa.example");
 expect(section().querySelectorAll("li.insight-row")).toHaveLength(5);
 offline=true;
 await act(async()=>{for (const callback of [...listeners]) callback()});
 expect(button("Try again")).toBeDefined();
  offline=false;
 await click(button("Try again"));
 expect(choice()).toContain("qa.example");
});
test("older backend identifies mockups sorted by activity",async()=>{
 const mock=(id: string,createdAt: number,updatedAt: number)=>({_id:id,source:{url:"https://example.com/",screen:""},title:id,createdByName:"Dana",threadCount:1,createdAt,updatedAt,listedAt:updatedAt});
 const result={page:[mock("New",20,20),mock("Old edited",10,30)],isDone:true,continueCursor:"2"};
 const client={watchQuery(){return {localQueryResult:()=>result,onUpdate:()=>()=>{},journal:()=>undefined}}};
 const {backend,real}=backendFor(client,{...features,insights:false});
 backend.useMockups=real.useMockups;
 const page=await render(<ConvexProvider client={client as any}><ProjectPage projectId="p"/></ConvexProvider>,{backend: backend as any});
 const section=[...page.querySelectorAll("section")].find(x=>x.querySelector("h2")?.textContent==="Mockups");
 const label=section!.querySelector("p.note")!.textContent;
 const titles=[...section!.querySelectorAll("a.insight-row-title")].map(x=>x.textContent);
 expect(titles).toEqual(["Old edited","New"]);
 expect(label).not.toBe("newest first");
});
