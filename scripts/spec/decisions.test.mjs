import test from "node:test";
import assert from "node:assert/strict";
import { decideAll,decide,possiblyNarrower } from "./decisions.mjs";
const base={wire:"/schema/nullable",from:{absent:true},to:{value:true},counts:{}};

test("evidence, dependencies and direction decide all six actions",()=>{
    const observed={...base,counts:{official:1}};
    assert.equal(decide(observed),"observed-relaxation");
    assert.equal(decide(base,{document:{quote:"Omit when absent."}}),"documented-correction");
    assert.equal(decide({...base,counts:{both:1,official:3}}),"local-repair");
    assert.equal(decide({...base,counts:{local:1}}),"local-repair");
    const tight={...base,counts:{consistent:1},wire:"/schema/required",to:{value:["id"]}};
    assert.equal(decide(tight,{document:{}}),"regularity");
    assert.equal(decide(base,{dependency:{file:"wrapper/iter.ts",line:42,wanted:"Check omission."}}),"deviation");
    assert.equal(decide(base),"provisional-drop");
    assert.equal(decide({...base,counts:{indeterminate:20}}),"provisional-drop");
});
test("a contraction cannot become an observed relaxation and annotations decide no row",()=>{
    for(const [facet,a,b] of [["enum",[1,2],[1]],["minLength",0,3],["maximum",30,5],["required",["id"],["name","id"]],
        ["type","number","integer"],["nullable",true,false],["additionalProperties",true,false]]) {
        assert.equal(possiblyNarrower({wire:"/schema/"+facet,from:{value:a},to:{value:b}}),true,facet);
    }
    assert.equal(possiblyNarrower({...base,wire:"/default"}),false);
});
test("each pointer is counted once at its least decided variant",()=>{
    const change=()=>({pointer:"/p",uses:[{...base,counts:{both:1}},{...base,counts:{official:1}},{...base}]});
    const a=decideAll({differences:[change()]});
    assert.equal(a.undecided,1);
    assert.equal(a.counts["provisional-drop"],1);
    assert.equal(a.counts["local-repair"],0);
    const mixed=change(); mixed.uses.pop();
    assert.equal(decideAll({differences:[mixed]}).counts["local-repair"],1);
    assert.throws(()=>decideAll({differences:[{pointer:"/lost",uses:[]}]}),/lost/);
});
test("a property name cannot be mistaken for a keyword and a replacement does not deprecate the original type",()=>{
    for(const name of ["type","enum","required","default","nullable","additionalProperties"]) {
        const wire="/schema/properties/"+name;
        assert.equal(possiblyNarrower({wire,from:{value:{type:"integer"}},to:{absent:true}}),false);
        assert.equal(possiblyNarrower({wire,from:{absent:true},to:{value:{type:"integer"}}}),false);
    }
    const use={wire:"/schema/type",from:{value:"object"},to:{value:"string"},counts:{official:2}};
    decideAll({differences:[{pointer:"/p",uses:[use]}]});
    assert.equal(use.scope,"widen-only");
    assert.equal(use.action,"observed-relaxation");
});
test("the member list, not an opaque hash, decides long enum contractions",async()=>{
    const {inventory}=await import("./decompose.mjs");
    const values=Array.from({length:200},(_,i)=>"value "+i);
    const doc=items=>({openapi:"3.0.0",paths:{"/":{get:{operationId:"get",responses:{200:{content:{
        "application/json":{schema:{type:"string",enum:items}},
    }}}}}}});
    const use=inventory(doc(values),doc(values.slice(0,-1))).differences[0].uses[0];
    assert.equal(possiblyNarrower(use),true);
});

test("a regularity requires at least one usable comparison and no counterexample",()=>{
    const use={wire:"/schema/required",from:{absent:true},to:{value:["id"]}};
    for(const counts of [{},{indeterminate:397},{official:1},{official:1,consistent:5}]) {
        const x={...use,counts};
        assert.equal(decide(x),"provisional-drop");
        assert.equal(decide(x,{document:{}}),"provisional-drop");
        assert.equal(decide(x,{dependency:{}}),"deviation");
    }
    assert.equal(decide({...use,counts:{consistent:1,indeterminate:4}}),"regularity");
    assert.equal(decide({...use,counts:{consistent:9,local:1}}),"local-repair");
});
test("key names and changes of constraint need the right direction",()=>{
    for(const key of ["type","format","enum","minimum","required","pattern","additionalProperties"]) {
        assert.equal(possiblyNarrower({wire:"/responses/200/headers/"+key,from:{absent:true},to:{value:true}}),false);
    }
    for (const [key,a,b] of [["exclusiveMinimum",false,true],["exclusiveMaximum",false,true],
        ["format","date","date-time"],["pattern","a","b"],["additionalProperties",true,{type:"string"}]]) {
        const use={wire:"/schema/"+key,from:{value:a},to:{value:b},counts:{official:1}};
        assert.equal(possiblyNarrower(use),true,key);
        assert.equal(decide(use),"provisional-drop",key);
    }
    const gone={wire:"/schema/properties/oldKey",from:{value:{type:"integer"}},to:{absent:true},counts:{consistent:1}};
    assert.equal(decide(gone),"provisional-drop");
    assert.equal(possiblyNarrower({...gone,wire:"/schema/format",from:{value:"int32"},to:{value:"int64"}}),false);
    assert.equal(possiblyNarrower({...gone,wire:"/schema/additionalProperties",from:{absent:true},to:{value:{type:"string"}}}),true);
    assert.equal(possiblyNarrower({...gone,wire:"/requestBody/required",from:{value:false},to:{value:true}}),true);
});
test("more values in the only branch of a composition make it wider, any other change of a branch may make it narrower",()=>{
    const branch=(values,more)=>[{type:"string",enum:values,...more}],two=branch(["A","B"]),three=branch(["A","B","C"]);
    for(const key of ["oneOf","anyOf","allOf"]) {
        const narrower=(a,b)=>possiblyNarrower({wire:"/schema/properties/who/"+key,from:{value:a},to:{value:b}});
        assert.equal(narrower(two,three),false,key);
        for(const [a,b] of [[three,two],[two,branch(["A","B","C"],{maxLength:1})],[two,[...three,{type:"integer"}]],[two,[{type:"string"}]]]) {
            assert.equal(narrower(a,b),true,key);
        }
        assert.equal(possiblyNarrower({wire:"/schema/"+key,from:{absent:true},to:{value:three}}),true,key);
    }
});
test("an item constraint needs support and nested properties can literally be named properties",()=>{
    const item={wire:"/schema/items",from:{absent:true},to:{value:{type:"object"}},counts:{}};
    assert.equal(decide(item,{document:{}}),"provisional-drop");
    const child={...item,wire:"/schema/properties/properties/required",to:{value:["field"]},counts:{consistent:1}};
    assert.equal(decide(child),"regularity");
    assert.equal(decide({...child,wire:"/schema/properties/properties/properties/required"}),"provisional-drop");
});
