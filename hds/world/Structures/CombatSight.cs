using System;
using hds.shared;

namespace hds
{
    /// <summary>Combat and stealth sight: the mapped floor path, plus an eye-height line against client geometry when available.</summary>
    internal static class CombatSight
    {
        internal static (double X, double Y, double Z) Position(WorldClient player)
        {
            double x=0, y=0, z=0;
            NumericalUtils.LtVector3dToDoubles(player.playerInstance.Position.getValue(), ref x, ref y, ref z);
            return (x, y, z);
        }

        internal static bool Between(WorldClient source, Mob target) =>
            From(source, target.getXPos(), target.getYPos(), target.getZPos());

        internal static bool Between(WorldClient source, WorldClient target)
        {
            var p = Position(target);
            return From(source, p.X, p.Y, p.Z);
        }

        internal static bool From(WorldClient source, double x, double y, double z)
        {
            var p = Position(source);
            return Clear(source, p.X, p.Y, p.Z, x, y, z);
        }

        internal static bool Clear(WorldClient source, double x, double y, double z, double tx, double ty, double tz) =>
            Line((ushort)source.playerData.getDistrictId(), x, y, z, tx, ty, tz, rejectUnmappedHeightDifference: false);

        internal enum Result { Clear, FloorBlocked, GeometryBlocked }

        /// <summary>
        /// Positions are 95 units above the floor; eyes are about 165 (LithTech characters stand about 180 tall), so the
        /// eye line runs 70 above each position.
        /// </summary>
        public const double EyeAbovePosition = 70;

        /// <summary>
        /// The client scripts' <c>physics.clearLine</c>, approximated. With the user's client install configured
        /// (MXO_INSTALL) and the sectors loaded, an eye-height line is tested against exterior prefabs and props and the
        /// placed interior prefabs: a hit blocks; a miss is clear and replaces the floor path, whose nav-mesh holes around
        /// props and low walls block lines a physics ray passes over. An indoor end counts only once the interior it
        /// stands in is loaded (ClientGeometry.InteriorLoaded); until then, or without geometry, the floor path decides.
        /// </summary>
        internal static Result Check(ushort district, double x, double y, double z, double tx, double ty, double tz,
            bool rejectUnmappedHeightDifference = true)
        {
            if (rejectUnmappedHeightDifference && Math.Abs(y - ty) > 150) return Result.FloorBlocked;
            bool? eye = ClientGeometry.Clear(district, x, y + EyeAbovePosition, z, tx, ty + EyeAbovePosition, tz);
            if (eye == false) return Result.GeometryBlocked;
            if (eye == true && Covered(district, x, y, z) && Covered(district, tx, ty, tz)) return Result.Clear;
            return NavMesh.HasSightPath(district, x, y, z, tx, ty, tz, rejectUnmappedHeightDifference)
                ? Result.Clear : Result.FloorBlocked;
        }

        /// <summary>Outdoors, or inside an interior whose geometry is loaded.</summary>
        internal static bool Covered(ushort district, double x, double y, double z) =>
            !Indoors(district, x, y, z) || ClientGeometry.InteriorLoaded(district, x, y + EyeAbovePosition, z);

        internal static bool Indoors(ushort district, double x, double y, double z) =>
            NavMesh.Locate(district, x, y, z, out NavLocation at) && at.indoors;

        internal static bool Line(ushort district, double x, double y, double z, double tx, double ty, double tz,
            bool rejectUnmappedHeightDifference = true) =>
            Check(district, x, y, z, tx, ty, tz, rejectUnmappedHeightDifference) == Result.Clear;
    }
}
