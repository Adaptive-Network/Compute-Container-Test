export default defineEventHandler(async (event) => {
  await requireUser(event);
  return useDb()`select key as "imageKey", packages, created_at as "createdAt" from images
    where script_id = ${getRouterParam(event, "id")!} order by created_at desc`;
});
