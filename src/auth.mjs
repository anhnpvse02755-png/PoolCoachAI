export function createAuth({ directus }) {
  return {
    async userFor(authorization) {
      if (!authorization?.startsWith('Bearer ')) return null;
      const token = authorization.slice(7).trim();
      if (!token) return null;
      try {
        return await directus.userIdForToken(token);
      } catch (error) {
        if (error.status === 401 || error.status === 403) return null;
        throw error;
      }
    },
  };
}
