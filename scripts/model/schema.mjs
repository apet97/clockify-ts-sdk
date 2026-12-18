import Ajv from "ajv/dist/2020.js";
import schema from "../../spec/model/model.schema.json" with {type:"json"};

export const families=Object.freeze(schema.$defs.claim.properties.family.enum);
const ajv=new Ajv({allowUnionTypes:true,strictTypes:false,strictRequired:false});
ajv.addSchema(schema);

// Validate at the input boundary. Graph, source and witness checks run
// separately because they require data outside a single JSON document.
export function validate(kind, value) {
    const check=ajv.getSchema(schema.$id+"#/$defs/"+kind);
    if (!check) throw new Error("Missing schema definition "+kind);
    if (!check(value)) {
        const sorted=check.errors.toSorted((a,b)=>b.instancePath.length-a.instancePath.length);
        const message=ajv.errorsText(sorted.slice(0,4),{dataVar:""});
        throw new Error("Invalid "+kind+" "+(value?.id??"")+" "+message);
    }
    return value;
}
