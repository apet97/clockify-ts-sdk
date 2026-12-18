import {isDeepStrictEqual as equal} from "node:util";
import {quotation} from "./sources.mjs";
import {contextOf,applies} from "./context.mjs";
import {scaffold} from "./operations.mjs";
import {transitionIndex,checkTransition} from "./transition-scan.mjs";
import {checkFilter,filterControl} from "./filters.mjs";
import {rateCheck} from "./rate-scan.mjs";
import {constrained,verifyFact} from "./observed.mjs";
import {support,observe} from "./outcomes.mjs";

function observed(model,transitions,op,claim) {
    const {corpus,resources,ops}=model;
    const resource=[...resources.values()].find(r=>
        [...r.generated,...r.match,...r.search.filters,...r.omission,...r.rates].includes(claim.id));
    const invalid=()=>{throw new Error("Unsupported observation "+claim.id);};
    if(!resource || claim.conflict || claim.evidence.length!==1 || claim.evidence[0].kind!=="recording")invalid();
    const rows=claim.evidence[0].rows.map(loc=>corpus.cite(loc,"sequence"));
    const write=rows.find(x=>x.row.operationId===op.operationId);
    const {request,settings,...context}=claim.context;
    if(settings)throw new Error("Missing contrast for "+claim.id);
    if(!write || !equal(contextOf(write),context) || !applies(claim.context,write)) {
        throw new Error("Unverified observation context "+claim.id);
    }
    if(resource.rates.includes(claim.id))return rateCheck(corpus,op,ops.get(resource.operations.get),claim);
    if(claim.value.rule==="filter") {
        if(rows.length!==2 || !filterControl(...rows,op,claim.value))throw new Error("Missing filter witness "+claim.id);
        const scan=support();
        observe(scan,{...rows[1],location:claim.evidence[0].rows[1]});
        return {claim,scan};
    }
    if(claim.family!=="clears" && !["generated","echo"].includes(claim.value.rule))invalid();
    return checkTransition(claim,op.operationId,resource,transitions);
}

export function verifyAuthored(model,transitions,op,c) {
    const {docs}=model;
    if(c.label==="observed") {
        const accepted=observed(model,transitions,op,c);
        constrained(c,c.value,value=>{
            if(value===c.value)return true;
            try {observed(model,transitions,op,{...c,value});}
            catch(error) {
                if(!/Unsupported rate|witness|counterexample|Invalid rate/.test(error.message))throw error;
                return false;
            }
            return true;
        });
        return accepted;
    }
    if(c.label==="documented") {
        for(const citation of c.evidence)quotation(docs,citation);
        if(c.value.rule==="filter")checkFilter(op,c,docs);
        else if(!op && !c.id.startsWith("rate."))throw new Error("Unsupported document "+c.id);
        else if(op) {
            const effect=scaffold(op,docs).claims.effect[0];
            if(!equal(effect,c))throw new Error("Unverified documented purpose "+c.id);
        }
    } else if(c.label==="inferred") {
        // All recording-backed inferences were matched by exact derivation.
        // Remaining inferences must be the consequences of documented reads.
        if(!op || !scaffold(op,docs).claims[c.family].some(x=>equal(x,c))) {
            throw new Error("Unsupported authored inference "+c.id);
        }
    } else if(c.evidence.length && !c.id.startsWith("rate."))throw new Error("Unsupported report "+c.id);
    return {claim:c};
}

export function verify(model) {
    const proofs=new Map();
    const transitions=transitionIndex(model.corpus,model.resources.values());
    for(const [id,{op,claim}] of model.index) {
        const fact=model.facts.get(id);
        proofs.set(id,fact?verifyFact(claim,fact,model):verifyAuthored(model,transitions,op,claim));
    }
    return proofs;
}
