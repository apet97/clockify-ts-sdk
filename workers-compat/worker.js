import { createClockifyClient } from "@apet97/clockify115-sdk";

export default {
  async fetch(_request, env) {
    const client = createClockifyClient({ apiKey: env.CLOCKIFY_API_KEY ?? "workers-compat" });
    const user = await client.users.getCurrentUser();
    return Response.json({ id: user.id });
  },
};
